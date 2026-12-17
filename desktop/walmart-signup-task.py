#!/usr/bin/env python3
"""Walmart account-creation task worker (Habibi Cart).

Mirrors pbandai-signup-task.py conventions:
- --config JSON: {email, password, firstName, lastName, proxy,
  smsEndpoint:{baseUrl,token,providerName}, otpEndpoint:{url,token},
  imap:{email,password,server,port}, attempt, maxAttempts, headless (hide),
  showBrowserSignalPath, profileDir, profileMode, sharedProfileDir, warmupEnabled,
  fastWarmup, warmupMaxSeconds, disableOffscreenPark, parkOffscreen, isolateRetries,
  perAttemptProfile, nameRetryOnVelocity, retrySameEmailOnBlock}
- Emits STATUS: / CREDENTIALS: / RESULT: lines on stdout.
- Firefox (invisible_playwright) / patchright + real Chrome, persistent profile, hidden
  by default (headed off-screen, real rendering). The window is ONLY revealed when the
  app creates the showBrowserSignalPath file (the queue's Show Browser button); the
  worker never puts it on screen on its own, and parks it again once a manual step
  (human verification, hand-typed code) is finished.

Profiles: profileMode defaults to "shared" (one shared profile dir so cookies
and localStorage age across runs instead of a fresh "virgin" profile). Before
relying on "shared", pre-warm it with `--warmup-profile --warmup-minutes N`
over a few runs; never run two signups against the same profile dir at once
(Chrome refuses to open a profile that is already in use). Set profileMode to
anything other than "shared" for the legacy per-email profile directory.

Flow: google.com -> walmart.com home (recorded arrival) -> account/login -> email
-> /account/signup -> humanized fill -> phone
from SMS bridge -> Create -> parse signUp GraphQL -> verification chain:
  1. /account/verifyyouraccount (email OTP from Connected Outlook/Graph or IMAP)
  2. /account/phone-otp-choice/sign-up ("Text me")
  3. /account/verifyyouraccount (phone OTP from SMS bridge)
  4. /account/passkeys/create ("Skip for now")
  5. back on walmart.com signed in
Press-and-hold challenges are solved automatically the same way Target's worker
does (12-18s hold, jitter, early release once cleared) while the window stays
parked off-screen; if the holds miss, the run asks the user to click Show Browser
and parks the window again once the challenge clears.
On soft block: one retry with a changed last name, else fail (the queue retries
on a rotated proxy).
"""

from __future__ import annotations

import argparse
import ctypes
import hashlib
import imaplib
import json
import math
import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from email import message_from_bytes
from email.header import decode_header, make_header
from email.utils import getaddresses, parsedate_to_datetime
from pathlib import Path

# invisible_playwright ships a patched Firefox with a Bayesian fingerprint
# sampler, proxy-aware timezone/locale/egress alignment and a hidden virtual
# display. It is the same stealth engine the Outlook/Target workers use.
# macOS support was dropped upstream, so the Chromium fallback covers darwin.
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

# Fallback engine for when invisible_playwright is unavailable or fails to
# launch (kept from the previous Chromium/patchright behavior).
try:
    from patchright.sync_api import sync_playwright
except Exception:
    try:
        from playwright.sync_api import sync_playwright
    except Exception:
        sync_playwright = None

SIGNUP_GRAPHQL_MATCH = "idp/graphql/SignUp"
CODE_RE = re.compile(r"\b(\d{4,8})\b")
VERIFICATION_CODE_RE = re.compile(r"\b(\d{6})\b")
CAPTCHA_IFRAME_RE = re.compile(r"arkose|funcaptcha|captcha|challenge", re.IGNORECASE)
_ENGINE = "unknown"

FIRST_NAMES = ["James", "Maria", "David", "Linda", "Robert", "Sarah", "Michael", "Emily",
               "Daniel", "Ashley", "Chris", "Jessica", "Matthew", "Amanda", "Joshua", "Melissa",
               "Andrew", "Nicole", "Ryan", "Stephanie", "Brandon", "Rachel", "Tyler", "Laura", "Kevin"]
LAST_NAMES = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis",
              "Rodriguez", "Martinez", "Hernandez", "Lopez", "Gonzalez", "Wilson", "Anderson", "Thomas",
              "Taylor", "Moore", "Jackson", "Martin", "Lee", "Thompson", "White", "Harris", "Clark"]


def _sleep(a, b=None):
    """Sleep a randomized interval. Accepts either _sleep(lo, hi) (samples a
    uniform draw between them) or _sleep(pre_sampled_seconds) (sleeps that exact
    duration). The single-argument form is used by call sites that sample their
    own random value first; the old two-required-args signature raised TypeError
    at those sites, which killed the run at pre-submit and warmup hover."""
    if b is None:
        b = a
    time.sleep(random.uniform(a, b))


def _safe_wait(page, ms):
    """Wait without crashing on a closed page; raise a clean, classifiable error instead."""
    try:
        page.wait_for_timeout(ms)
    except Exception as exc:
        try:
            closed = page.is_closed()
        except Exception:
            closed = True
        if closed:
            raise RuntimeError("Browser window was closed.")
        raise


def report_status(stage, message):
    print("STATUS: %s %s" % (stage, message), flush=True)


def report_credentials(password, phone):
    print("CREDENTIALS: " + json.dumps({"password": password, "phone": phone}), flush=True)


def log_line(path, msg):
    try:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write("[%s] %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg))
    except Exception:
        pass


class _Http2ProtocolError(RuntimeError):
    def __init__(self, message, saved_href=""):
        super().__init__(message)
        self.saved_href = saved_href


def classify_failure(exc):
    text = (str(exc) or "").lower()
    # A Python-level error (TypeError, AttributeError, NameError, IndexError,
    # KeyError) is a bug in this worker, not a verdict from Walmart. It is
    # classified as `unknown` so the queue refunds the attempt and re-runs on a
    # rotated proxy instead of spending one of the email's three tries on it.
    if isinstance(exc, (TypeError, AttributeError, NameError, IndexError, KeyError)):
        return "unknown"
    if "closed" in text or "window was closed" in text:
        return "closed"
    if "already" in text and ("account" in text or "exist" in text):
        return "exists"
    if (text.startswith("hard_block") or "hard_block:" in text
            or "can't create" in text or "cannot create" in text
            or "soft-block" in text or "soft block" in text or "softblock" in text):
        return "auth_denied"
    # A bot challenge that could not be cleared says something about the exit IP's
    # reputation, so it must reach the queue as `captcha` (15s x attempt backoff +
    # proxy denial penalty) instead of falling through to `unknown` (generic backoff).
    if ("bot challenge" in text or "captcha" in text
            or "press-and-hold" in text or "recaptcha" in text or "hcaptcha" in text):
        return "captcha"
    if "email verification code" in text:
        return "otp"
    if "sms" in text or "otp" in text or "verification code" in text:
        return "sms"
    if ("proxy" in text or "tunnel" in text or "407" in text
            or "http_response_code_failure" in text or "err_proxy" in text
            or "err_tunnel" in text or "err_http2_protocol_error" in text
            or "err_connection_" in text or "chrome-error://" in text):
        return "proxy"
    if "timeout" in text or "timed out" in text:
        return "timeout"
    return "unknown"


def parse_proxy(proxy_string):
    if not proxy_string:
        return None
    raw = proxy_string.strip()
    m = re.match(r"^([a-z0-9]+)://", raw, flags=re.I)
    scheme = m.group(1).lower() if m else "http"
    clean = raw[m.end():] if m else raw
    parts = clean.split(":")
    if len(parts) < 2:
        return None
    host, port = parts[0], parts[1]
    server = "%s://%s:%s" % (scheme, host, port)
    if len(parts) >= 4:
        return {"server": server, "username": parts[2], "password": ":".join(parts[3:])}
    return {"server": server}


def generate_password(n=14):
    import string
    upper = string.ascii_uppercase
    lower = string.ascii_lowercase
    digits = string.digits
    syms = "!@#$%^&*"
    pw = [random.choice(upper), random.choice(lower), random.choice(digits), random.choice(syms)]
    pool = upper + lower + digits + syms
    pw += [random.choice(pool) for _ in range(max(8, n) - 4)]
    random.shuffle(pw)
    return "".join(pw)

def _first_visible(page, selectors):
    for sel in selectors:
        try:
            loc = page.locator(sel)
            cnt = loc.count()
            for i in range(min(cnt, 5)):
                node = loc.nth(i)
                try:
                    if node.is_visible():
                        return node
                except Exception:
                    continue
        except Exception:
            continue
    return None


def _is_interactive_field(node):
    try:
        return bool(node.evaluate(
            "el => {"
            "  const tag = (el.tagName || '').toLowerCase();"
            "  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;"
            "  if (el.isContentEditable) return true;"
            "  const role = (el.getAttribute('role') || '').toLowerCase();"
            "  return role === 'textbox' || role === 'combobox' || role === 'spinbutton';"
            "}"
        ))
    except Exception:
        return False


def field(page, label_patterns, css):
    # Prefer explicit CSS selectors first: Walmart's React Aria forms put aria-label on
    # non-editable <label> elements whose `for` doesn't match the input's dynamic id, so
    # get_by_label(...).first resolves to <label> instead of the <input>/combobox.
    hit = _first_visible(page, css)
    if hit is not None:
        return hit
    for pat in label_patterns:
        try:
            loc = page.get_by_label(re.compile(pat, re.I))
            cnt = loc.count()
            for i in range(min(cnt, 6)):
                node = loc.nth(i)
                try:
                    if node.is_visible() and _is_interactive_field(node):
                        return node
                except Exception:
                    continue
        except Exception:
            pass
    return None


def _bezier_path(x0, y0, x1, y1, steps):
    """Sample a cubic bezier between two points whose control points are randomly
    offset, so the pointer follows a natural curved arc instead of Playwright's
    uniform straight-line interpolation."""
    dx = x1 - x0
    dy = y1 - y0
    dist = max(1.0, (dx * dx + dy * dy) ** 0.5)
    # Bow scales with travel distance, capped so small moves stay small.
    bow = min(dist * 0.35, 220.0)
    sign = 1.0 if random.random() < 0.5 else -1.0
    # Asymmetric control offsets: a real hand does not draw a symmetric arc.
    off1 = bow * random.uniform(0.2, 0.7) * sign
    off2 = bow * random.uniform(0.2, 0.7) * (1.0 if random.random() < 0.6 else -1.0)
    nx = -dy / dist
    ny = dx / dist
    c1x = x0 + dx * 0.3 + nx * off1
    c1y = y0 + dy * 0.3 + ny * off1
    c2x = x0 + dx * 0.7 + nx * off2
    c2y = y0 + dy * 0.7 + ny * off2
    pts = []
    for i in range(1, steps + 1):
        t = i / float(steps)
        # Smoothstep easing: slow departure, fast middle, slow arrival. This is what
        # makes the motion read as a hand rather than a linear interpolation.
        e = t * t * (3.0 - 2.0 * t)
        mt = 1.0 - e
        bx = mt * mt * mt * x0 + 3 * mt * mt * e * c1x + 3 * mt * e * e * c2x + e * e * e * x1
        by = mt * mt * mt * y0 + 3 * mt * mt * e * c1y + 3 * mt * e * e * c2y + e * e * e * y1
        # Sub-pixel jitter so consecutive points are never a perfectly smooth curve.
        bx += random.uniform(-1.2, 1.2)
        by += random.uniform(-1.2, 1.2)
        pts.append((bx, by))
    return pts


def _approach_points(tx, ty, from_x=None, from_y=None):
    """Waypoints for the final approach onto a target.

    Playwright interpolates mouse.move linearly between the current and next point, so
    the curvature has to come from the waypoints themselves. Emission slows as the target
    is reached (Fitts's law: big fast saccades, fine slow corrections near the target)."""
    # Start from wherever the cursor already is when we know it, else a plausible
    # off-target point so the approach still has a visible arc.
    if from_x is None or from_y is None:
        from_x = tx + random.uniform(-320.0, 320.0)
        from_y = ty + random.uniform(-240.0, 240.0)
    pts = []
    steps = random.randint(10, 22)
    for i in range(1, steps + 1):
        t = i / float(steps)
        # Decelerating easing: most of the travel happens early, then it creeps in.
        e = 1.0 - (1.0 - t) ** 2.2
        pts.append((from_x + (tx - from_x) * e, from_y + (ty - from_y) * e))
    return pts


def human_move_and_click(page, locator):
    try:
        locator.scroll_into_view_if_needed(timeout=5000)
    except Exception:
        pass
    try:
        box = locator.bounding_box()
    except Exception:
        box = None
    if box and box["width"] > 0 and box["height"] > 0:
        # Land away from dead center: human clicks cluster toward the safe side of a
        # target, never at the exact geometric midpoint every single time.
        tx = box["x"] + box["width"] * random.uniform(0.25, 0.75)
        ty = box["y"] + box["height"] * random.uniform(0.3, 0.7)
        # Playwright's click position is relative to the element's own box, which is
        # exactly the off-center offset we want.
        rel_x = tx - box["x"]
        rel_y = ty - box["y"]
        try:
            # Occasionally sweep past the target and come back to correct, the way a
            # person who mis-aims does. Only on some clicks so it stays believable.
            if random.random() < 0.2:
                for px, py in _bezier_path(tx + random.uniform(18.0, 60.0) * random.choice([-1.0, 1.0]),
                                           ty + random.uniform(12.0, 45.0) * random.choice([-1.0, 1.0]),
                                           tx, ty, random.randint(8, 16)):
                    page.mouse.move(px, py)
                    _sleep(0.006, 0.022)
                _sleep(0.06, 0.18)
            # Approach the target along a decelerating path. Playwright interpolates
            # mouse.move linearly, so the waypoints are emitted one at a time with
            # per-step jitter to keep the motion non-uniform.
            for px, py in _approach_points(tx, ty):
                page.mouse.move(px, py)
                _sleep(0.004, 0.014)
        except Exception:
            pass
        # Commit with a real press-and-release hold time. `position` puts the pointer
        # off-center instead of dead center; `delay` avoids an instantaneous down/up.
        _sleep(0.05, 0.19)
        try:
            locator.click(timeout=5000, position={"x": rel_x, "y": rel_y},
                          delay=random.randint(40, 120))
        except Exception:
            try:
                locator.click(timeout=5000, force=True)
            except Exception:
                pass
    else:
        try:
            locator.click(timeout=5000)
        except Exception:
            try:
                locator.click(timeout=5000, force=True)
            except Exception:
                pass


def _hold_on_element(page, locator, hold_min=0.7, hold_max=2.0):
    """Press-and-hold the pointer on an element for a randomized duration with
    micro-drift, the way a person pauses on a field before typing (matches the
    recorded flow's HOLD gesture on the email input)."""
    try:
        box = locator.bounding_box()
    except Exception:
        box = None
    if not box or box["width"] <= 0 or box["height"] <= 0:
        return
    tx = box["x"] + box["width"] * random.uniform(0.35, 0.75)
    ty = box["y"] + box["height"] * random.uniform(0.35, 0.7)
    try:
        page.mouse.move(tx, ty, steps=random.randint(6, 12))
        _sleep(0.05, 0.15)
        page.mouse.down()
    except Exception:
        return
    started = time.monotonic()
    hold = random.uniform(hold_min, hold_max)
    try:
        while time.monotonic() - started < hold:
            # Tiny hand tremor while holding, never leaving the element.
            if random.random() < 0.5:
                try:
                    page.mouse.move(tx + random.uniform(-1.5, 1.5),
                                    ty + random.uniform(-1.5, 1.5), steps=2)
                except Exception:
                    pass
            _sleep(0.12, 0.35)
    finally:
        try:
            page.mouse.up()
        except Exception:
            pass
    _sleep(0.15, 0.45)


def _clear(locator):
    try:
        locator.click()
        _sleep(0.05, 0.15)
        locator.press("Control+A")
        locator.press("Delete")
    except Exception:
        try:
            locator.fill("")
        except Exception:
            pass


def _key_delay():
    """Per-keystroke delay with a human-like skewed distribution.

    Uniform-random timing between two bounds is detectably machine-like: real typing
    has a characteristic distribution where most keystrokes are quick, with a tail of
    slow ones. Sample a log-normal centered near 70ms and clamp to plausible bounds."""
    base = random.lognormvariate(math.log(70.0), 0.55)
    return max(28.0, min(620.0, base))


# Adjacent-key mistypes: when a wrong key is typed it is nearly always one that sits
# next to the intended key on a QWERTY layout, not a random character.
_QWERTY_RIGHT = {"a": "s", "s": "d", "d": "f", "f": "g", "g": "h", "h": "j", "j": "k", "k": "l",
                 "q": "w", "w": "e", "e": "r", "r": "t", "t": "y", "y": "u", "u": "i", "i": "o", "o": "p",
                 "z": "x", "x": "c", "c": "v", "v": "b", "b": "n", "n": "m"}


def human_type(page, locator, text, clear=False):
    try:
        locator.scroll_into_view_if_needed(timeout=5000)
    except Exception:
        pass
    try:
        locator.click(timeout=5000)
    except Exception:
        try:
            locator.focus(timeout=3000)
        except Exception:
            pass
    _sleep(0.12, 0.35)
    if clear:
        _clear(locator)
        _sleep(0.08, 0.2)
    n = len(text)
    # Typo budget: roughly one slip per ~20 characters, and never on short strings
    # where a correction would look unnatural rather than human.
    typo_quota = n // 20
    for i in range(n):
        ch = text[i]
        # ~5% of keystrokes land on the adjacent key, get noticed, and are corrected.
        # type_and_verify re-reads the final value, so a mistake here costs nothing
        # as long as it is always put right.
        do_typo = (typo_quota > 0 and i >= 3 and random.random() < 0.05)
        if do_typo:
            wrong = _QWERTY_RIGHT.get(ch.lower(), ch)
            if wrong == ch:
                do_typo = False
        if do_typo:
            # Simulate the slip correctly: hit the WRONG key, pause as if noticing,
            # backspace it, then hit the CORRECT key. The previous version typed the
            # correct key first and appended the wrong one, which left a doubled char
            # in the field. Every typo is corrected, so the field always ends correct.
            try:
                page.keyboard.type(wrong)
            except Exception:
                pass
            _sleep(0.09, 0.24)
            # A pause, as if noticing the mistake.
            _sleep(0.12, 0.35)
            try:
                page.keyboard.press("Backspace")
            except Exception:
                pass
            _sleep(0.07, 0.19)
            typo_quota -= 1
        # Type the correct character, then wait for the next one. Keystroke timing is
        # sampled per key rather than as one flat delay for a whole chunk.
        try:
            locator.press_sequentially(ch)
        except Exception:
            try:
                page.keyboard.type(ch)
            except Exception:
                break
        # Hesitation: mostly a short beat, occasionally a longer one. The longer tail
        # is what breaks up the otherwise even cadence of fast typing.
        r = random.random()
        if r < 0.06:
            _sleep(0.05, 0.14)
        elif r < 0.09:
            _sleep(0.3, 0.75)
        else:
            _sleep(0.0, 0.015)
        # Long words and spaces between fields get a slightly bigger beat.
        if ch == " ":
            _sleep(0.02, 0.09)
        else:
            _sleep(0.0, _key_delay() / 1000.0)
    _sleep(0.12, 0.35)


def _value_matches(val, text, digits_only=False):
    if val is None:
        return False
    if digits_only:
        return re.sub(r"\D", "", val) == re.sub(r"\D", "", text)
    return val == text or val.replace(" ", "") == text.replace(" ", "")


def type_and_verify(page, locator, text, label, digits_only=False):
    for attempt in range(2):
        human_type(page, locator, text, clear=(attempt > 0))
        try:
            val = locator.input_value()
        except Exception:
            val = None
        if _value_matches(val, text, digits_only=digits_only):
            return
    # Final fallback: fill() directly in case keystrokes were dropped by input masking.
    try:
        locator.scroll_into_view_if_needed(timeout=3000)
        locator.click(timeout=5000)
        locator.fill(text)
        _sleep(0.15, 0.3)
        if _value_matches(locator.input_value(), text, digits_only=digits_only):
            return
    except Exception:
        pass
    raise RuntimeError("%s did not populate as expected." % label)


def human_scroll(page, times=2):
    for _ in range(max(1, times)):
        try:
            page.mouse.wheel(0, random.randint(180, 460))
        except Exception:
            pass
        _sleep(0.3, 0.9)


# ---- Habibi Cart SMS bridge (same endpoints as the Bandai worker) ----
def sms_api_request(sms_endpoint, method, path, body=None, query=None):
    if not sms_endpoint or not sms_endpoint.get("baseUrl") or not sms_endpoint.get("token"):
        raise RuntimeError("No SMS provider configured. Connect an SMS API provider in Settings -> SMS Providers.")
    params = {"token": sms_endpoint["token"]}
    if query:
        params.update(query)
    url = "%s%s?%s" % (sms_endpoint["baseUrl"].rstrip("/"), path, urllib.parse.urlencode(params))
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read().decode("utf-8")
    return json.loads(raw) if raw else {}


def request_sms_number(sms_endpoint, service="walmart"):
    res = sms_api_request(sms_endpoint, "POST", "/sms/request", body={"service": service})
    if not res.get("ok") or not res.get("phone"):
        raise RuntimeError(res.get("error") or "SMS provider failed to allocate a US phone number.")
    return str(res.get("orderId", "")), str(res["phone"])


def poll_sms_code(sms_endpoint, order_id, page, timeout=120):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if page.is_closed():
                raise RuntimeError("Browser closed while waiting for SMS verification code.")
        except Exception:
            pass
        try:
            res = sms_api_request(sms_endpoint, "GET", "/sms/code", query={"orderId": order_id})
        except Exception:
            res = {}
        code = res.get("code")
        if code and CODE_RE.fullmatch(str(code).strip()):
            return str(code).strip()
        if str(res.get("status", "")).lower() in ("canceled", "cancelled", "expired", "failed"):
            return None
        try:
            page.wait_for_timeout(3000)
        except Exception:
            time.sleep(3)
    return None


def cancel_sms_order(sms_endpoint, order_id):
    try:
        sms_api_request(sms_endpoint, "POST", "/sms/cancel", body={"orderId": order_id})
    except Exception:
        pass


def finish_sms_order(sms_endpoint, order_id):
    try:
        sms_api_request(sms_endpoint, "POST", "/sms/finish", body={"orderId": order_id})
    except Exception:
        pass

if sys.platform == "win32":
    from ctypes import wintypes

    class _PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD),
                    ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
                    ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                    ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long),
                    ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260)]

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32

    def _descendant_pids():
        pids = set()
        root = os.getpid()
        snap = kernel32.CreateToolhelp32Snapshot(0x00000002, 0)
        if snap == -1:
            return {root}
        parent = {}
        pe = _PROCESSENTRY32W()
        pe.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
        try:
            ok = kernel32.Process32FirstW(snap, ctypes.byref(pe))
            while ok:
                parent[int(pe.th32ProcessID)] = int(pe.th32ParentProcessID)
                ok = kernel32.Process32NextW(snap, ctypes.byref(pe))
        finally:
            kernel32.CloseHandle(snap)
        children = {}
        for pid, ppid in parent.items():
            children.setdefault(ppid, []).append(pid)
        stack = [root]
        while stack:
            cur = stack.pop()
            for ch in children.get(cur, []):
                if ch not in pids:
                    pids.add(ch)
                    stack.append(ch)
        return pids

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
        """Keeps hidden Firefox invisible & click-through on the real monitor on Windows, with
        instant Show Browser reveal into the visible viewport and `hide()` support for Walmart's
        captcha reveal/re-hide cycle."""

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
            if sys.platform != "win32":
                return
            self._thread = threading.Thread(target=self._watch_loop, daemon=True)
            self._thread.start()

        def stop(self):
            self._stop_event.set()
            if self._thread is not None:
                self._thread.join(timeout=1.5)

        def _consume_show_signal(self):
            """Drop the one-shot Show Browser request once it has been honoured.

            Leaving the flag file in place made every later hide() spring back open,
            because the watcher re-revealed the parked window on its next tick."""
            path = self.show_signal_path
            if not path:
                return
            try:
                Path(path).unlink(missing_ok=True)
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
            if was_hidden or force:
                report_status("browser_shown", "Browser window opened on screen.")

        def hide(self):
            """Re-hide the window (used after a captcha is solved)."""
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
                        # One click, one reveal: consume the request so a later
                        # hide() is not immediately undone by this loop.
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

    class WindowController(BrowserWindowController):
        """Chromium fallback: --window-position parks the window at launch, so the
        background thread only has to watch the Show Browser signal file and drag the
        window on screen (or back off it) with the win32 helpers."""

        def __init__(self, hidden=True, show_signal_path=None, park_offscreen=True, slot_index=0):
            super().__init__(hidden, show_signal_path, slot_index=slot_index)
            self.hidden = bool(hidden)
            self.park_offscreen = bool(park_offscreen)
            # Only move the window when this controller exists to keep it parked. With
            # "Hide browser" off the user wants it on screen, so dragging it to
            # -16000 would fight that choice.
            self._can_move_window = bool(hidden and park_offscreen)

        def reveal(self, force=False):
            if not self.is_hidden and not force:
                return
            if self._can_move_window or force:
                # Chromium was launched parked at -30000,-30000; drag it back on screen.
                super().reveal(force=force)
                return
            self.is_hidden = False
            report_status("browser_shown", "Browser window shown on screen.")

        def hide(self):
            if self.is_hidden:
                return
            if self._can_move_window:
                super().hide()
                return
            self.is_hidden = True
            report_status("browser_hidden", "Browser window hidden (off-screen).")

        def start(self):
            self._thread = threading.Thread(target=self._loop, daemon=True)
            self._thread.start()

        def _loop(self):
            while not self._stop_event.is_set():
                try:
                    if self.show_signal_path and os.path.exists(self.show_signal_path):
                        # One click, one reveal (see _consume_show_signal).
                        self._consume_show_signal()
                        self.reveal(force=True)
                except Exception:
                    pass
                time.sleep(0.35)
else:
    class WindowController:
        def __init__(self, hidden=True, show_signal_path=None, park_offscreen=True, slot_index=0):
            self.hidden = bool(hidden)
            self.is_hidden = bool(hidden)
            self.show_signal_path = show_signal_path
            self.signal = show_signal_path
            self.park_offscreen = bool(park_offscreen)
            self.slot_index = max(0, int(slot_index or 0))
            self._stop_event = threading.Event()
            self._thread = None
            self._root_pid = os.getpid()

        def _darwin_descendant_pids(self):
            try:
                out = subprocess.check_output(["ps", "-eo", "pid=,ppid="], text=True, timeout=2)
                children = {}
                for line in out.splitlines():
                    parts = line.split()
                    if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                        children.setdefault(int(parts[1]), []).append(int(parts[0]))
                found = []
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

        def _darwin_set_visibility(self, visible):
            if sys.platform != "darwin":
                return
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

        def start(self):
            if sys.platform != "darwin":
                return
            self._thread = threading.Thread(target=self._watch_loop, daemon=True)
            self._thread.start()

        def stop(self):
            self._stop_event.set()
            if self._thread is not None:
                self._thread.join(timeout=1.5)

        def _watch_loop(self):
            while not self._stop_event.is_set():
                try:
                    if self.show_signal_path and Path(self.show_signal_path).exists():
                        try:
                            Path(self.show_signal_path).unlink(missing_ok=True)
                        except Exception:
                            pass
                        self.reveal(force=True)
                    if self.is_hidden:
                        self._darwin_set_visibility(False)
                except Exception:
                    pass
                self._stop_event.wait(0.35)

        def reveal(self, force=False):
            was_hidden = self.is_hidden
            self.is_hidden = False
            self._darwin_set_visibility(True)
            if was_hidden or force:
                report_status("browser_shown", "Browser window shown on screen.")

        def hide(self):
            if self.is_hidden:
                return
            self.is_hidden = True
            self._darwin_set_visibility(False)
            report_status("browser_hidden", "Browser window hidden (off-screen).")


def proxy_geo(proxy_config):
    try:
        if proxy_config:
            server = proxy_config.get("server", "")
            hp = server.split("://", 1)[-1]
            user = proxy_config.get("username")
            pw = proxy_config.get("password")
            purl = ("http://%s:%s@%s" % (urllib.parse.quote(str(user)), urllib.parse.quote(str(pw or "")), hp)) if user else server
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": purl, "https": purl}))
        else:
            opener = urllib.request.build_opener()
        # latitude/longitude are requested so the browser's Geolocation API can be made
        # to agree with where the proxy actually exits (see _grant_geolocation).
        rq = urllib.request.Request("http://ip-api.com/json/?fields=status,countryCode,timezone,isp,as,hosting,mobile,query,lat,lon,city",
                                    headers={"User-Agent": "Mozilla/5.0"})
        with opener.open(rq, timeout=15) as r:
            geo = json.loads(r.read(600).decode("utf-8", "replace"))
        if (geo.get("status") or "").lower() == "success":
            server_hp = ((proxy_config or {}).get("server") or "direct").split("://", 1)[-1]
            report_status("proxy_geo",
                          "proxy %s | country=%s | as=%s | hosting=%s | mobile=%s"
                          % (server_hp, geo.get("countryCode"), geo.get("as"),
                             geo.get("hosting"), geo.get("mobile")))
        return geo
    except urllib.error.HTTPError as exc:
        if exc.code == 407:
            report_status("proxy_blocked",
                          "Proxy authentication failed (HTTP 407): the proxy rejected the saved username/password.")
            return {"status": "auth_failed", "message": "HTTP 407 Proxy Authentication Required"}
        report_status("proxy_warn", "geo lookup failed: HTTP %s %s" % (exc.code, exc.reason))
        return {}
    except Exception as exc:
        report_status("proxy_warn", "geo lookup failed: %s" % exc)
        return {}


# Failure substrings that mean "this exit IP is dead", as opposed to "Walmart
# objected to this account". A dead proxy should be refunded, not counted against
# the email's attempts, so it is detected up front instead of after a full launch.
_DEAD_PROXY_MARKERS = (
    "ERR_PROXY_CONNECTION_FAILED", "ERR_TUNNEL_CONNECTION_FAILED",
    "ERR_INVALID_AUTH_CREDENTIALS", "ERR_NO_SUPPORTED_PROXIES",
    "ERR_SOCKS_CONNECTION_FAILED", "ERR_SOCKET_NOT_CONNECTED",
    "ERR_CONNECTION_TIMED_OUT", "ERR_TIMED_OUT", "ERR_CONNECTION_REFUSED",
    "ERR_PROXY_UNREACHABLE",
)


def _is_dead_proxy_error(message):
    if not message:
        return False
    text = str(message).upper()
    return any(marker in text for marker in _DEAD_PROXY_MARKERS)


def proxy_preflight(proxy_config, timeout=12):
    """Probe a proxy before any browser launch and decide if it is worth using.

    Returns (alive, reason). A proxy that accepts a connection but serves a
    non-US exit IP is still 'alive' -- that is the queue's US-only check, not a
    dead proxy. This only separates truly unreachable/refusing exits so the queue
    can refund the attempt instead of burning it on a launch that cannot succeed.
    Never raises: on any probe failure we report and let the caller decide."""
    if not proxy_config or not proxy_config.get("server"):
        return True, "direct"
    server = proxy_config["server"]
    try:
        hp = server.split("://", 1)[-1]
        user = proxy_config.get("username")
        pw = proxy_config.get("password")
        if user:
            purl = "http://%s:%s@%s" % (urllib.parse.quote(str(user)), urllib.parse.quote(str(pw or "")), hp)
        else:
            purl = "http://%s" % hp
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": purl, "https": purl}))
        req = urllib.request.Request("http://ip-api.com/json/?fields=countryCode,query",
                                     headers={"User-Agent": "Mozilla/5.0"})
        with opener.open(req, timeout=timeout) as r:
            body = r.read(400).decode("utf-8", "replace")
        data = json.loads(body) if body else {}
        country = (data.get("countryCode") or "").upper()
        if not country:
            return True, "reachable"
        return True, country
    except urllib.error.HTTPError as exc:
        if exc.code == 407:
            return False, "HTTP 407 Proxy Authentication Required"
        return False, "HTTP %s %s" % (exc.code, exc.reason)
    except Exception as exc:
        msg = str(exc)
        if _is_dead_proxy_error(msg) or isinstance(exc, (urllib.error.URLError, TimeoutError, ConnectionRefusedError)):
            return False, msg[:200] or "proxy unreachable"
        # Anything else (e.g. ip-api rate limiting) -- do not block the launch on a
        # probe hiccup; let the browser attempt be the real judge.
        return True, "probe inconclusive (%s)" % msg[:120]


_RECORDINGS_ROOT = None


def _get_recordings_dir(config=None):
    global _RECORDINGS_ROOT
    if config and config.get("runtimeDir"):
        _RECORDINGS_ROOT = Path(config["runtimeDir"]).resolve() / "walmart-recordings"
    if _RECORDINGS_ROOT is not None:
        _RECORDINGS_ROOT.mkdir(parents=True, exist_ok=True)
        return _RECORDINGS_ROOT
    fallback = Path(__file__).resolve().parent.parent / "recordings"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def message_matches_recipient(msg, target_recipient=None):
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


def reveal_position(slot_index=0):
    slot = max(0, int(slot_index or 0)) % 4
    return (100 + slot * 52, 80 + slot * 40)


def sanitize_diag_token(task_id=None):
    raw = str(task_id or os.getpid())
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "", raw)[:16]
    return cleaned or str(os.getpid())


_ACTIVE_TASK_ID = ""


def _is_pid_alive(pid):
    try:
        pid_int = int(pid)
    except Exception:
        return False
    if pid_int <= 0:
        return False
    if sys.platform == "win32":
        try:
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid_int)
            if not handle:
                return False
            try:
                exit_code = ctypes.c_ulong()
                if ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                    return exit_code.value == 259  # STILL_ACTIVE
                return True
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return False
    try:
        os.kill(pid_int, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except Exception:
        return False


def _clear_stale_profile_locks(profile_dir):
    pdir = Path(profile_dir)
    if not pdir.exists():
        return
    # If SingletonLock encodes a live Chrome PID (hostname-PID symlink or file), leave the active profile alone.
    singleton_lock = pdir / "SingletonLock"
    lock_pid = None
    try:
        if singleton_lock.is_symlink():
            target = os.readlink(singleton_lock)
            m = re.search(r"-(\d+)$", target)
            if m:
                lock_pid = int(m.group(1))
        elif singleton_lock.exists():
            raw = singleton_lock.read_text(encoding="utf-8", errors="ignore").strip()
            m = re.search(r"(?:^|-)(\d+)$", raw)
            if m:
                lock_pid = int(m.group(1))
    except Exception:
        pass
    if lock_pid is not None and _is_pid_alive(lock_pid):
        return
    for name in ("SingletonLock", "SingletonSocket", "SingletonCookie"):
        lock_file = pdir / name
        try:
            if lock_file.is_symlink() or lock_file.exists():
                lock_file.unlink()
        except Exception:
            pass


# Common real-world desktop viewports, each with the device pixel ratio a real machine
# of that class actually reports. Picking a (size, DPR) pair together matters: a
# 1920x1080 window claiming DPR 1 is plausible, but a mismatched pair is a tell.
_WINDOW_PRESETS = [
    (1366, 768, 1),
    (1536, 864, 1),
    (1920, 1080, 1),
    (1440, 900, 2),
    (1680, 1050, 2),
]

# Geometry chosen per account. Keyed by email (not a single global) so two accounts are
# NOT forced onto the same preset, while a repeated call for the same account still
# returns an identical fingerprint.
_WINDOW_BY_EMAIL = {}


def _choose_window(email):
    """Pick (width, height, dpr) deterministically for an account.

    Hashing the email rather than calling random keeps the fingerprint stable across
    attempts and across process restarts, so the profile's stored state matches the
    geometry it was created with. Different accounts hash to different presets."""
    key = (email or "").strip().lower()
    if not key:
        # No account to key on (shared warmup): pick once and reuse it.
        if "_shared" not in _WINDOW_BY_EMAIL:
            _WINDOW_BY_EMAIL["_shared"] = _WINDOW_PRESETS[random.randrange(len(_WINDOW_PRESETS))]
        return _WINDOW_BY_EMAIL["_shared"]
    if key not in _WINDOW_BY_EMAIL:
        digest = hashlib.sha256(key.encode("utf-8")).digest()
        _WINDOW_BY_EMAIL[key] = _WINDOW_PRESETS[
            int.from_bytes(digest[:4], "big") % len(_WINDOW_PRESETS)]
    return _WINDOW_BY_EMAIL[key]


def _window_size_arg(email=None):
    w, h, _dpr = _choose_window(email)
    return "--window-size=%d,%d" % (w, h)


def launch_args(hidden, disable_http2=False, park_offscreen=True, email=None, slot_index=0):
    _choose_window(email)
    rx, ry = reveal_position(slot_index)
    pos = "-30000,-30000" if (hidden and park_offscreen and sys.platform == "win32") else ("%d,%d" % (rx, ry))
    args = ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check",
            _window_size_arg(email), "--window-position=%s" % pos,
            # Keep the parked (off-screen) window rendering like a foreground window.
            "--disable-backgrounding-occluded-windows",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-features=CalculateNativeWinOcclusion"]
    if disable_http2:
        args.append("--disable-http2")
    # Only force the scale factor when it is not the default 1: setting --force-device-scale-factor=1
    # can override the OS and make DPR look *more* synthetic than leaving it alone.
    _w, _h, dpr = _choose_window(email)
    if dpr and dpr != 1:
        args.append("--force-device-scale-factor=%d" % dpr)
    return args


def _profile_seed_copy(src, dst):
    """Seed a fresh per-account profile from the warm shared profile.

    Copies the state that makes a profile look aged (cookies, Local Storage,
    preferences, the trust/consent stores) while skipping regenerated caches and
    transient dirs, which are both large and worthless to reuse. Any failure here is
    non-fatal: the caller still gets a usable (cold) profile directory."""
    if dst.exists():
        return True
    skip = shutil.ignore_patterns(
        "Cache", "Code Cache", "GPUCache", "DawnCache", "ShaderCache", "GrShaderCache",
        "Service Worker", "Crashpad", "component_crx_cache", "optimization_guide_*",
        "BrowserMetrics", "Segmentation Platform", "Safe Browsing Cookies",
        "SingletonLock", "SingletonSocket", "SingletonCookie", "DevToolsActivePort",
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


def _profile_slug_for_email(email):
    normalized = (email or "").strip().lower()
    safe = re.sub(r"[^a-zA-Z0-9]+", "_", normalized).strip("_")[:28] or "acct"
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:10]
    return "%s-%s" % (safe, digest)


def resolve_profile_dir(config, email, attempt=1):
    base = config.get("profileDir")
    if base:
        return Path(base).resolve()

    default_mode = "per-account" if email else "shared"
    mode = (config.get("profileMode") or default_mode).lower()
    rec_dir = _get_recordings_dir(config)
    isolate_retries = bool(config.get("isolateRetries", False))
    per_attempt = bool(config.get("perAttemptProfile", False))

    if mode == "shared":
        root = Path(config.get("sharedProfileDir") or (rec_dir / "profiles" / "wmt-shared"))
        # Keeping every account in one profile means they all share cookies and
        # localStorage, so the Walmart cookies from a previous signup are already
        # present on the next one -- the single strongest "same machine, same person"
        # signal. When an account is known, derive an isolated profile that is SEEDED
        # from the warm shared profile instead of reusing it, so the aged state is kept
        # but each account keeps its own cookies going forward.
        if email:
            slug = _profile_slug_for_email(email)
            acct_dir = root.parent / ("wmt-%s" % slug)
            if not acct_dir.exists() and root.exists():
                _profile_seed_copy(root, acct_dir)
            acct_dir.mkdir(parents=True, exist_ok=True)
            return acct_dir.resolve()
        # Keep the pre-warmed wmt-shared profile on attempt 1; on retries start
        # from a fresh copy so tainted state from a blocked/failed attempt can't
        # carry over.
        if attempt > 1:
            root = root.parent / (root.name + ("-try%d" % attempt))
        root.mkdir(parents=True, exist_ok=True)
        return root.resolve()

    root = rec_dir / "profiles"
    root.mkdir(parents=True, exist_ok=True)
    slug = _profile_slug_for_email(email or "acct")
    if attempt > 1 and (per_attempt or isolate_retries):
        return (root / ("wmt-%s-try%d" % (slug, attempt))).resolve()
    return (root / ("wmt-" + slug)).resolve()

def _ensure_country_us(page):
    combo_selectors = [
        'div[role="combobox"][aria-label*="country / region" i]',
        '[role="combobox"][aria-label*="country / region" i]',
        'div[role="combobox"][aria-label*="Select your country" i]',
        '[role="combobox"][aria-label*="Select your country" i]',
        'div[aria-label*="country / region" i]',
        'div[aria-label*="Select your country" i]',
    ]
    for _attempt in range(2):
        try:
            combo = _first_visible(page, combo_selectors)
            if not combo:
                return
            try:
                lbl = (combo.get_attribute("aria-label") or "").lower()
                txt = (combo.inner_text() or "").lower()
                if "united states" in lbl or "united states" in txt:
                    return
            except Exception:
                pass
            human_move_and_click(page, combo)
            opt = None
            end = time.monotonic() + 2.5
            while time.monotonic() < end:
                opt = _first_visible(page, [
                    '#UnitedStates-label',
                    'li#UnitedStates',
                    '[role="option"]:has-text("United States")',
                    'li:has-text("United States")',
                ])
                if opt:
                    break
                _safe_wait(page, 200)
            if opt:
                human_move_and_click(page, opt)
                _sleep(0.35, 0.75)
                try:
                    lbl = (combo.get_attribute("aria-label") or "").lower()
                    txt = (combo.inner_text() or "").lower()
                    if "united states" in lbl or "united states" in txt:
                        return
                except Exception:
                    return
        except Exception:
            pass


def _first_last_fields(page):
    fn = field(page, [r"First name"], [
        'input[name="firstName"]',
        'input[autocomplete="given-name"]',
        'input[name*="firstName" i]',
        'input[aria-label*="First name" i]',
        'input[name*="first" i]',
    ])
    ln = field(page, [r"Last name"], [
        'input[name="lastName"]',
        'input[autocomplete="family-name"]',
        'input[name*="lastName" i]',
        'input[aria-label*="Last name" i]',
        'input[name*="last" i]',
    ])
    return fn, ln


def _fill_form(page, first, last, phone, password, log=None, email=""):
    fn, ln = _first_last_fields(page)
    if not fn or not ln:
        raise RuntimeError("Could not find First/Last name fields on the signup form.")
    type_and_verify(page, fn, first, "First name")
    _sleep(0.3, 0.7)
    type_and_verify(page, ln, last, "Last name")
    _sleep(0.3, 0.7)
    _ensure_country_us(page)
    ph = field(page, [r"Phone number"], [
        'input[type="tel"][autocomplete="tel"]',
        'input[type="tel"]',
        'input[autocomplete="tel"]',
        'input[name*="phone" i]',
        'input[aria-label*="Phone number" i]',
    ])
    if not ph:
        raise RuntimeError("Could not find Phone number field on the signup form.")
    type_and_verify(page, ph, phone, "Phone number", digits_only=True)
    _sleep(0.3, 0.7)
    pw = field(page, [r"Create a password", r"password"], [
        'input[name="newPassword"]',
        'input[autocomplete="new-password"]',
        'input[type="password"]',
        'input[name*="password" i]',
        'input[aria-label*="Create a password" i]',
    ])
    if not pw:
        raise RuntimeError("Could not find password field on the signup form.")
    # The recording clicked the password "Show" button once before typing, a
    # human habit to confirm the generated password. Best-effort: if the button
    # is absent or already reveals the text, skip it.
    show_btn = _first_visible(page, [
        'button[aria-label="Show Create a password*"]',
        'button[aria-label*="Show" i]',
    ])
    if show_btn:
        try:
            human_move_and_click(page, show_btn)
            _sleep(0.4, 0.9)
        except Exception:
            pass
        # "Show" flips the input from type=password to type=text, so the old
        # locator may no longer match. Re-resolve before typing.
        pw = field(page, [r"Create a password", r"password"], [
            'input[name="newPassword"]',
            'input[autocomplete="new-password"]',
            'input[type="text"][name*="password" i]',
            'input[type="password"]',
            'input[name*="password" i]',
            'input[aria-label*="Create a password" i]',
        ]) or pw
    type_and_verify(page, pw, password, "Password")
    # Recorded habit: hide the password again once it has been confirmed, so the
    # field is masked before the form is submitted. Only fires when the field is
    # actually revealed (Walmart swaps the aria-label between Show and Hide), and
    # the Show locator is kept as a fallback for builds that do not relabel it.
    try:
        revealed = bool(pw.evaluate("el => (el.type || '').toLowerCase() === 'text'"))
    except Exception:
        revealed = False
    if revealed:
        hide_btn = _first_visible(page, [
            'button[aria-label="Hide Create a password*"]',
            'button[aria-label*="Hide" i]',
            'button[aria-label="Show Create a password*"]',
            'button[aria-label*="Show" i]',
        ])
        if hide_btn:
            try:
                human_move_and_click(page, hide_btn)
                _sleep(0.4, 1.0)
                if log:
                    log("password_hidden")
            except Exception:
                pass
    if log:
        log("form_filled first_name=%s last_name=%s email=%s phone=***-***-%s"
            % ("yes" if first else "no", "yes" if last else "no",
               "yes" if email else "no", (phone or "")[-4:]))


def _review_form_before_submit(page, log=None):
    """The recorded post-password beat, done with real gestures instead of dead
    sleeps: flip the Walmart marketing toggle twice, scan the form up and then
    down, settle the pointer, and hand off to the submit.

    The toggle is clicked twice (check, then uncheck) so the interaction reads as
    a person changing their mind, and the final state is always UNCHECKED -- the
    recording's end state."""
    report_status("pre_submit", "Reviewing the form before submitting...")
    mk = _first_visible(page, [
        '#marketingCheckboxLabel',
        '[data-testid="marketing-optin"]',
        'label:has-text("marketing emails")',
        'input[name*="marketing" i]',
    ])

    def _marketing_checked():
        """Read the switch state in one round-trip: the input inside the label, the
        label itself, or a control that shares its wrapper all expose it."""
        try:
            return mk.evaluate(
                "el => {"
                "  const read = (n) => {"
                "    if (!n) return null;"
                "    if (typeof n.checked === 'boolean') return n.checked;"
                "    const a = n.getAttribute && n.getAttribute('aria-checked');"
                "    return (a === null || a === undefined) ? null : (a === 'true');"
                "  };"
                "  const inner = el.querySelector('input[type=\"checkbox\"], [role=\"switch\"], input');"
                "  if (inner) { const v = read(inner); if (v !== null) return v; }"
                "  const self = read(el);"
                "  if (self !== null) return self;"
                "  if (el.parentElement) {"
                "    const sib = el.parentElement.querySelector('input[type=\"checkbox\"], [role=\"switch\"]');"
                "    if (sib) { const v = read(sib); if (v !== null) return v; }"
                "  }"
                "  return null;"
                "}"
            )
        except Exception:
            return None

    if mk is not None:
        start_state = _marketing_checked()
        # Two clicks: the first flips away from the current state, the second flips
        # back, so the box ends exactly where it began (unchecked).
        for _i in range(2):
            try:
                human_move_and_click(page, mk)
            except Exception:
                break
            _sleep(0.8, 1.8)
        # If it somehow started checked, the two flips left it checked: one more
        # click forces the recorded UNCHECKED end state.
        if _marketing_checked() is True:
            try:
                human_move_and_click(page, mk)
                _sleep(0.6, 1.4)
            except Exception:
                pass
        if log:
            log("marketing_toggle start=%s end=%s"
                % ("checked" if start_state is True else
                   ("unchecked" if start_state is False else "unknown"),
                   "checked" if _marketing_checked() is True else "unchecked"))

    # Scroll up the form, the way someone re-reads the fields above.
    for _ in range(random.randint(1, 2)):
        try:
            page.mouse.wheel(0, -random.randint(240, 520))
        except Exception:
            pass
        _sleep(0.5, 1.2)

    # Scroll back down to the Create Account button.
    for _ in range(random.randint(1, 2)):
        try:
            page.mouse.wheel(0, random.randint(320, 620))
        except Exception:
            pass
        _sleep(0.4, 1.0)

    _settle_pointer(page)
    _sleep(0.4, 1.0)


def _retype_names(page, first, last):
    fn, ln = _first_last_fields(page)
    if fn and first is not None:
        type_and_verify(page, fn, first, "First name (retry)")
    if ln and last is not None:
        type_and_verify(page, ln, last, "Last name (retry)")


def _retype_phone(page, phone):
    ph = field(page, [r"Phone number"], [
        'input[type="tel"][autocomplete="tel"]',
        'input[type="tel"]',
        'input[autocomplete="tel"]',
        'input[name*="phone" i]',
        'input[aria-label*="Phone number" i]',
    ])
    if not ph:
        raise RuntimeError("Could not find Phone number field on the signup form.")
    type_and_verify(page, ph, phone, "Phone number (retry)", digits_only=True)


_PHONE_REJECT_CODES = {
    "PHONE_VELOCITY_CHECK_INKIRU_FAILED",
    "PHONE_ALREADY_IN_USE",
    "PHONE_INVALID",
    "PHONE_NUMBER_ALREADY_EXISTS",
    "PHONE_BLACKLISTED",
}

# Three rapid submits inside ~15s was observed to trigger repeated
# PHONE_VELOCITY_CHECK_INKIRU_FAILED; 45s is a starting value to tune.
_PHONE_RETRY_COOLDOWN_S = 45


def _signup_outcome(body):
    try:
        r = ((((body or {}).get("data") or {}).get("signUp")) or {})
        if not isinstance(r, dict):
            return ("error", str(body)[:200])
        errs = r.get("errors") or []
        if errs:
            first = errs[0] if isinstance(errs[0], dict) else {"code": str(errs[0]), "message": ""}
            code = str(first.get("code") or "").strip()
            msg = str(first.get("message") or "").strip()
            if code and msg:
                detail = "%s: %s" % (code, msg)
            else:
                detail = code or msg or "error"
            upper = code.upper()
            if upper == "PHONE_VELOCITY_CHECK_INKIRU_FAILED":
                return ("velocity", detail)
            if upper in _PHONE_REJECT_CODES or (
                "PHONE" in upper and any(k in upper for k in ("VELOCITY", "INVALID", "IN_USE", "EXISTS", "BLOCK", "LIMIT", "INKIRU"))
            ):
                return ("phone_rejected", detail)
            if upper == "EMAIL_ALREADY_IN_USE" or ("EMAIL" in upper and ("ALREADY" in upper or "EXISTS" in upper)):
                return ("email_exists", detail)
            return ("softblock", detail)
        if r.get("auth") or r.get("authCode"):
            return ("success", "authenticated")
        if r.get("generateOtpResult"):
            return ("otp", "send SMS verification")
        return ("unknown", str(body)[:200])
    except Exception as exc:
        return ("error", str(exc))


def _settle_pointer(page):
    """Let the pointer drift idly for a moment, the way a hand does while a person
    reads a form before committing to submit."""
    for _ in range(random.randint(1, 3)):
        try:
            page.mouse.move(random.randint(200, 900), random.randint(200, 600),
                            steps=random.randint(10, 20))
        except Exception:
            break
        _sleep(0.15, 0.55)


def _submit_create(page, log, window_ctrl=None):
    # Only a couple of rounds here: the review beat already ran, so a modal that
    # just appeared gets caught without burning 20s hunting for one.
    _dismiss_walmart_overlays(page, log, max_rounds=2)
    if _captcha_present(page):
        _handle_captcha(page, log, window_ctrl)
    # Re-find the button AFTER overlay/captcha handling so the locator is fresh.
    btn = _first_visible(page, ['button[name="Create Account"]',
                                'button:has-text("Create Account")',
                                'button[name="Continue"]:has-text("Continue")'])
    if not btn:
        raise RuntimeError("Could not find the Create Account button.")

    # Pre-submit hesitation: a person does not fire the submit button the instant the
    # last field fills. Idle, move the pointer, then approach it from off-center.
    report_status("pre_submit", "Reviewing the form before submitting...")
    _sleep(random.uniform(1.0, 2.2))
    _settle_pointer(page)
    _sleep(random.uniform(0.5, 1.4))

    responses = []
    def _on_resp(resp):
        try:
            if SIGNUP_GRAPHQL_MATCH in resp.url:
                responses.append(resp)
        except Exception:
            pass
    page.on("response", _on_resp)

    try:
        human_move_and_click(page, btn)

        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            if responses:
                resp = responses[0]
                try:
                    status = resp.status
                except Exception:
                    status = "?"
                try:
                    url = resp.url
                except Exception:
                    url = "?"
                raw = ""
                try:
                    raw = resp.text() or ""
                except Exception:
                    raw = ""
                log("SignUp response status=%s url=%s body=%s" % (status, url, raw[:2500]))
                try:
                    return resp.json()
                except Exception:
                    try:
                        return json.loads(raw)
                    except Exception:
                        return {"_error": "could not parse SignUp response"}

            banner = _hard_block_banner(page)
            if banner:
                return {"_error": "hard_block: %s" % banner}

            if _captcha_present(page):
                _handle_captcha(page, log, window_ctrl)
                # Re-resolve the button after the challenge; the page may have
                # re-rendered or the button may now be enabled.
                btn = _first_visible(page, ['button[name="Create Account"]',
                                            'button:has-text("Create Account")',
                                            'button[name="Continue"]:has-text("Continue")'])
                if btn:
                    human_move_and_click(page, btn)
                continue

            try:
                page.wait_for_timeout(500)
            except Exception:
                time.sleep(0.5)

        return {"_error": "Timeout waiting for SignUp GraphQL response."}
    finally:
        try:
            page.remove_listener("response", _on_resp)
        except Exception:
            pass


def _enter_otp(page, code, form_scope=None, submit_selector=None):
    """Fill Walmart's verification code boxes (a row of 6 single-digit inputs like
    #input-verificationCode, #input-verificationCode-1 ... -5, or one combined input)
    and click the matching Continue button."""
    scope = page.locator(form_scope).first if form_scope else page
    boxes = scope.locator('input[id*="verificationCode" i], input[autocomplete="one-time-code"], '
                          'input[inputmode="numeric"], input[maxlength="6"]').filter(visible=True)
    try:
        count = boxes.count()
    except Exception:
        count = 0
    if count >= 6:
        # One digit per box. Each digit is typed as a keystroke with per-digit pacing
        # rather than pasted via fill(): fill() lands the whole value instantly, which
        # is a clean machine signature. If a digit is rejected by an input mask, fall
        # back to fill() for that digit so the code still lands.
        for idx, digit in enumerate(str(code)[:6]):
            box = boxes.nth(idx)
            try:
                human_move_and_click(page, box)
            except Exception:
                pass
            _sleep(0.06, 0.22)
            try:
                box.press_sequentially(digit)
            except Exception:
                try:
                    box.fill(digit)
                except Exception:
                    try:
                        box.fill(digit, force=True)
                    except Exception:
                        pass
            # Reading each code digit is slower than typing a name; vary it so the
            # six boxes are not filled at one uniform cadence.
            _sleep(0.10, 0.42)
        _sleep(0.3, 0.7)
    else:
        inp = field(page, [r"verification code", r"enter code", r"code"],
                    ['input[name*="code" i]', 'input[autocomplete="one-time-code"]',
                     'input[inputmode="numeric"]', 'input[maxlength="6"]', 'input[type="tel"]'])
        if not inp:
            raise RuntimeError("Could not find the verification code input.")
        type_and_verify(page, inp, str(code), "verification code")
        _sleep(0.3, 0.7)
    if submit_selector:
        btn = _first_visible(page, [submit_selector])
    else:
        btn = _first_visible(page, ['button[name="Continue"]', 'button:has-text("Continue")',
                                    'button:has-text("Verify")', 'button:has-text("Submit")',
                                    'button[type="submit"]'])
    if btn:
        human_move_and_click(page, btn)

def _wait_for(page, selector, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            loc = page.locator(selector)
            if loc.count() > 0 and loc.first.is_visible():
                return True
        except RuntimeError:
            raise
        except Exception:
            pass
        _safe_wait(page, 400)
    return False


def _wait_url(page, substr, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if substr in (page.url or "").lower():
                return True
        except Exception:
            pass
        _safe_wait(page, 400)
    return False


def _diff_name(current, pool):
    for _ in range(20):
        cand = random.choice(pool)
        if cand.lower() != (current or "").lower():
            return cand
    return random.choice(pool)


def _wait_account_success(page, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            u = (page.url or "").lower()
            if "identity.walmart.com" not in u and "walmart.com" in u:
                return True
            if page.locator('text=/sign out|my account|account settings/i').count() > 0:
                return True
        except Exception:
            pass
        _safe_wait(page, 500)
    return False

def fetch_code_from_graph_endpoint(otp_endpoint, since_ms):
    """Poll the app's local OTP endpoint (Connected Outlook mailbox) for a Walmart code."""
    if not otp_endpoint or not otp_endpoint.get("url"):
        return None
    try:
        url = ("%s?token=%s&since=%d&kind=code&retailer=walmart"
               % (otp_endpoint["url"], urllib.parse.quote(str(otp_endpoint.get("token", ""))), int(since_ms)))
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


def fetch_walmart_code_from_imap(imap_config, since_ms=0, skip=(), minutes_back=10, target_recipient=None):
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
        status, data = mail.search(None, "(SINCE %s)" % since)
        msg_ids = data[0].split() if (status == "OK" and data and data[0]) else []
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=minutes_back)
        requested_cutoff = (
            datetime.fromtimestamp(max(0, since_ms) / 1000.0, tz=timezone.utc) - timedelta(seconds=30)
            if since_ms
            else None
        )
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
                    if msg_dt < cutoff:
                        continue
                    if requested_cutoff is not None and msg_dt < requested_cutoff:
                        continue
                except Exception:
                    pass
            sender = (str(make_header(decode_header(msg.get("From", "")))) or "").lower()
            subject = (str(make_header(decode_header(msg.get("Subject", "")))) or "").lower()
            if "walmart" not in sender and "walmart" not in subject and "wal-mart" not in sender and "wal-mart" not in subject:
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


def retrieve_walmart_email_code(otp_endpoint, imap_config, since_ms, skip=(), timeout=90, target_recipient=None):
    """Poll Connected Outlook (Graph) then IMAP for the Walmart email verification code."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        code = fetch_code_from_graph_endpoint(otp_endpoint, since_ms)
        if code and code not in skip:
            report_status("code_found", "Retrieved Walmart email verification code from Connected Outlook.")
            return code
        if imap_config:
            code = fetch_walmart_code_from_imap(
                imap_config, since_ms=since_ms, skip=skip, target_recipient=target_recipient
            )
            if code:
                report_status("code_found", "Retrieved Walmart email verification code via IMAP.")
                return code
        time.sleep(4)
    return None


# --- Email verification code: phased wait, one Resend, then a manual handover -----
# A silent inbox used to kill the attempt after a 90s poll. Now: 60s automatic, click the
# page's "Resend code" once and wait 2 more minutes, then hand the browser over to the
# user (still parked until they click Show Browser) so the code can be typed in by hand.
EMAIL_CODE_AUTO_WAIT_S = 60
EMAIL_CODE_RESEND_WAIT_S = 120
EMAIL_CODE_MANUAL_WAIT_S = 360

WALMART_RESEND_CODE_SELECTORS = [
    'button:has-text("Resend code")',
    'a:has-text("Resend code")',
    'button:has-text("Resend")',
    'a:has-text("Resend")',
    'button[name*="resend" i]',
    '[data-automation-id*="resend" i]',
    '[data-testid*="resend" i]',
    '#iResendCode',
]

WALMART_RESEND_DISCLOSURE_SELECTORS = [
    'button:has-text("Didn\'t get")',
    'a:has-text("Didn\'t get")',
    'button:has-text("Didn\'t receive")',
    'a:has-text("Didn\'t receive")',
    'button:has-text("No code")',
    'a:has-text("No code")',
]


def _email_otp_form_visible(page):
    """True while Walmart's email OTP form is still waiting for a code."""
    try:
        if page.locator('form#verify-email-otp-form').filter(visible=True).count() == 0:
            return False
        return page.locator('form#verify-email-otp-form input').filter(visible=True).count() > 0
    except Exception:
        return False


def _email_otp_has_text(page):
    """True once the user has started typing into the OTP boxes themselves."""
    try:
        return bool(page.evaluate(
            "() => Array.from(document.querySelectorAll('form#verify-email-otp-form input'))"
            ".some(i => (i.value || '').trim().length > 0)"
        ))
    except Exception:
        # Unknown state: assume the user is typing so the code is never typed over them.
        return True


def _click_walmart_resend_code(page, log=None):
    """Click the page's own Resend-code control on the Walmart email OTP screen."""
    try:
        btn = _first_visible(page, WALMART_RESEND_CODE_SELECTORS)
        if not btn:
            # Some builds tuck the control behind a "Didn't get a code?" disclosure.
            disclosure = _first_visible(page, WALMART_RESEND_DISCLOSURE_SELECTORS)
            if disclosure:
                human_move_and_click(page, disclosure)
                _sleep(0.6, 1.4)
                btn = _first_visible(page, WALMART_RESEND_CODE_SELECTORS)
        if not btn:
            return False
        human_move_and_click(page, btn)
        _sleep(0.8, 1.6)
        return True
    except Exception as exc:
        if log:
            log("resend_click_error=%s" % type(exc).__name__)
        return False


def _resolve_email_code(page, otp_endpoint, imap_config, since_ms, skip, window_ctrl, log, target_recipient=None):
    """Collect Walmart's email verification code the way the email task does.

    Phase 1: poll Connected Outlook/IMAP for 60s. Phase 2: click "Resend code" once and
    poll for another 2 minutes. Phase 3: hand over to the user -- the window stays parked
    off-screen until they click Show Browser, and is parked again as soon as the code is
    accepted (or after EMAIL_CODE_MANUAL_WAIT_S if nothing arrives).

    Returns (code, state) with state in {'auto', 'resent', 'manual', 'expired'}.
    `code` is None for 'manual' (the user typed it) and 'expired'.
    """
    report_status("code_wait",
                  "Waiting for the Walmart email verification code (up to %ds)..."
                  % EMAIL_CODE_AUTO_WAIT_S)
    code = retrieve_walmart_email_code(otp_endpoint, imap_config, since_ms, skip=skip,
                                      timeout=EMAIL_CODE_AUTO_WAIT_S,
                                      target_recipient=target_recipient)
    if code:
        return code, "auto"

    resent_since = int(time.time() * 1000)
    if _click_walmart_resend_code(page, log):
        report_status("code_resend",
                      "No code after %ds - clicked Resend code. Waiting up to %ds more..."
                      % (EMAIL_CODE_AUTO_WAIT_S, EMAIL_CODE_RESEND_WAIT_S))
    else:
        report_status("code_resend_warn",
                      "No code after %ds and no Resend control was visible."
                      % EMAIL_CODE_AUTO_WAIT_S)
        report_status("code_wait",
                      "Still waiting for the Walmart email verification code (up to %ds)..."
                      % EMAIL_CODE_RESEND_WAIT_S)
    code = retrieve_walmart_email_code(otp_endpoint, imap_config, resent_since, skip=skip,
                                      timeout=EMAIL_CODE_RESEND_WAIT_S,
                                      target_recipient=target_recipient)
    if code:
        return code, "resent"

    report_status("code_manual",
                  "Action needed - click Show Browser and type the Walmart verification "
                  "code; the window closes itself once the code is accepted...")
    deadline = time.monotonic() + EMAIL_CODE_MANUAL_WAIT_S
    next_poll = time.monotonic() + 12
    while time.monotonic() < deadline:
        try:
            if page.is_closed():
                raise RuntimeError("Browser window was closed during verification.")
        except RuntimeError:
            raise
        except Exception:
            pass
        if not _email_otp_form_visible(page):
            report_status("code_manual_done",
                          "Verification code entered in the browser - continuing...")
            _sleep(1.0, 2.0)
            if window_ctrl is not None and not window_ctrl.is_hidden:
                window_ctrl.hide()
            return None, "manual"
        if time.monotonic() >= next_poll:
            next_poll = time.monotonic() + 12
            # A late email can still land while the user is looking at the window; type it
            # in for them, but only while the boxes are still untouched.
            if not _email_otp_has_text(page):
                late = retrieve_walmart_email_code(otp_endpoint, imap_config, resent_since,
                                                  skip=skip, timeout=1,
                                                  target_recipient=target_recipient)
                if late:
                    if window_ctrl is not None and not window_ctrl.is_hidden:
                        window_ctrl.hide()
                    return late, "manual"
        try:
            page.wait_for_timeout(1000)
        except Exception:
            time.sleep(1.0)
    if window_ctrl is not None and not window_ctrl.is_hidden:
        window_ctrl.hide()
    return None, "expired"


def _hard_block_banner(page):
    try:
        loc = page.locator('text=/can\'t create your account|cannot create your account/i').filter(visible=True)
        cnt = loc.count()
        for idx in range(min(cnt, 5)):
            try:
                txt = " ".join((loc.nth(idx).inner_text(timeout=800) or "").split())
            except Exception:
                continue
            if txt and re.search(r"can(?:'t|not) create your account", txt, re.I):
                return txt[:180]
    except Exception:
        pass
    return None


def _raise_hard_block(email, banner):
    # Hard block is account/session-level, not phone-level: retrying with the
    # same email or a fresh proxy inside minutes will keep getting blocked.
    raise RuntimeError(
        "HARD_BLOCK: Walmart refused account creation for %s (%s). "
        "Do not retry this email; requeue with a new email, new proxy, "
        "and a warm profile after a cooldown of at least 30 minutes."
        % (email, banner)
    )


def _verify_chain(page, email, otp_endpoint, imap_config, sms_endpoint, order_id, phone, window_ctrl, log):
    """Walk Walmart's post-Create verification chain:
    email OTP -> 'Text me' -> phone OTP -> skip passkeys -> account success."""
    tried_email_codes = []
    email_code_since = int(time.time() * 1000) - 60 * 1000
    phone_code_entered = False
    deadline = time.monotonic() + 360
    while time.monotonic() < deadline:
        try:
            if page.is_closed():
                raise RuntimeError("Browser window was closed during verification.")
        except RuntimeError:
            raise
        except Exception:
            pass

        _dismiss_walmart_overlays(page, log)
        if _captcha_present(page):
            _handle_captcha(page, log, window_ctrl)
            continue

        u = (page.url or "").lower()

        # Success: back on walmart.com (or account UI visible) with no further forms.
        if _wait_account_success(page, 2):
            # Recorded tail gesture: after skipping passkeys the user clicked the
            # header Walmart logo to land on walmart.com/account. Best-effort.
            try:
                logo = _first_visible(page, ['[data-automation-id="header-walmartLogo"]'])
                if logo:
                    human_move_and_click(page, logo)
                    _sleep(1.5, 3.0)
            except Exception:
                pass
            return True

        # Recorded gesture: after skipping passkeys the recording hit a "Try again"
        # error panel. If it is present, click it; the loop then re-checks state.
        try:
            retry_btn = page.locator('button:has-text("Try again")').filter(visible=True)
            if retry_btn.count() > 0:
                report_status("retry_again", "Clicking 'Try again' on the post-signup panel...")
                human_move_and_click(page, retry_btn.first)
                _sleep(1.5, 3.0)
                continue
        except Exception:
            pass

        # 1. Passkey page: skip it.
        if "passkey" in u:
            skip = _first_visible(page, ['a:has-text("Skip for now")', 'button:has-text("Skip for now")',
                                         'text=/skip for now/i'])
            if skip:
                report_status("passkey_skip", "Skipping passkey setup...")
                human_move_and_click(page, skip)
                _sleep(1.5, 2.5)
                continue

        # 2. Phone delivery choice: "Text me".
        textme = _first_visible(page, ['button[name="textMe"]', 'button:has-text("Text me")'])
        if textme:
            report_status("sms_choice", "Choosing text-message delivery for the phone code...")
            human_move_and_click(page, textme)
            _sleep(1.5, 2.5)
            continue

        # 3. Email OTP form: 60s automatic, one Resend + 2 minutes, then the user types it
        # into the revealed browser (which is parked again once the code is accepted).
        email_form = page.locator('form#verify-email-otp-form').filter(visible=True)
        if email_form.count() > 0 and page.locator('form#verify-email-otp-form input').filter(visible=True).count() > 0:
            waited_from = time.monotonic()
            code, code_state = _resolve_email_code(page, otp_endpoint, imap_config,
                                                   email_code_since, tried_email_codes,
                                                   window_ctrl, log, target_recipient=email)
            # The phased wait can run for minutes; hand that time back to the outer chain
            # deadline so the steps after the code are not cut off.
            deadline += time.monotonic() - waited_from
            if code_state == "expired":
                raise RuntimeError("No Walmart email verification code received.")
            if not code:
                # The user entered the code by hand; re-read the page state.
                _sleep(1.0, 2.0)
                continue
            tried_email_codes.append(code)
            report_status("code_enter", "Entering the email verification code...")
            _enter_otp(page, code, form_scope='form#verify-email-otp-form',
                       submit_selector='form#verify-email-otp-form > button')
            _sleep(2.0, 3.5)
            continue

        # 4. Phone OTP form (only after email verification + "Text me").
        phone_form = page.locator('form#verify-phone-otp-form').filter(visible=True)
        if phone_form.count() > 0 and page.locator('form#verify-phone-otp-form input').filter(visible=True).count() > 0 and not phone_code_entered:
            report_status("sms_wait", "Waiting for SMS code on ***-***-%s..." % phone[-4:])
            code = poll_sms_code(sms_endpoint, order_id, page, timeout=150)
            if not code:
                raise RuntimeError("No SMS verification code received.")
            report_status("sms_enter", "Received SMS code - submitting verification...")
            _enter_otp(page, code, form_scope='form#verify-phone-otp-form',
                       submit_selector='form#verify-phone-otp-form > button')
            phone_code_entered = True
            _sleep(2.0, 3.5)
            continue

        _safe_wait(page, 1200)
    return _wait_account_success(page, 3)


def _captcha_present(page):
    try:
        if page.locator('text=/robot or human|activate and hold|confirm that you.{0,4}re human|press .{0,3}hold|verify you.{0,4}re human|are you a robot/i').count() > 0:
            return True
        if "/blocked" in (page.url or "").lower():
            return True
        if page.locator('#px-captcha, .px-captcha, [data-testid="captcha"], [id*="px-captcha" i]').count() > 0:
            return True
        if page.locator('iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="arkoselabs" i], iframe[src*="funcaptcha" i], iframe[title*="challenge" i]').count() > 0:
            return True
    except Exception:
        pass
    return False


def _on_screen_box(box, min_w, min_h):
    if not box:
        return False
    return (box.get("width") or 0) >= min_w and (box.get("height") or 0) >= min_h


def _visible_challenge_frame(page):
    """Return the frame element of the first attached AND visibly sized challenge iframe."""
    try:
        for frame in page.frames:
            try:
                if frame == page.main_frame:
                    continue
                if frame.is_detached():
                    continue
                if not CAPTCHA_IFRAME_RE.search(frame.url or ""):
                    continue
                element = frame.frame_element()
                if element is None:
                    continue
                if _on_screen_box(element.bounding_box(), 40, 30):
                    return element
            except Exception:
                continue
    except Exception:
        return None
    return None


def _has_challenge_frame(page):
    """True only when an interactive challenge is actually rendered on screen.

    A solved PerimeterX widget frequently stays attached but hidden, so matching the
    broad `_captcha_present` selectors after success reports "still blocked" and burns
    every retry. Covers both iframe-hosted challenges AND the inline widget Walmart
    renders directly on the main page (it has no captcha iframe at all)."""
    if _visible_challenge_frame(page) is not None:
        return True
    try:
        # Inline challenge widgets (main-page PerimeterX renders in the page itself).
        for sel in ['#px-captcha', '.px-captcha', '[data-testid="captcha"]']:
            try:
                loc = page.locator(sel).filter(visible=True)
                for index in range(min(loc.count(), 3)):
                    if _on_screen_box(loc.nth(index).bounding_box(), 20, 15):
                        return True
            except Exception:
                continue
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


def _find_challenge_box(page):
    """Locate the press-and-hold target, preferring the real button over the iframe box
    (same strategy as the Microsoft worker's find_challenge_button_box)."""
    scopes = [page]
    try:
        scopes.extend(frame for frame in page.frames if frame != page.main_frame)
    except Exception:
        pass

    # 1) The actual "Press & Hold" button (on-page or inside the challenge frame).
    deadline = time.monotonic() + 5.0
    for scope in scopes:
        if time.monotonic() > deadline:
            break
        try:
            btn = scope.get_by_role("button", name=re.compile(r"press\s*(?:&|and)\s*hold", re.I)).filter(visible=True)
            if btn.count() > 0:
                try:
                    box = btn.first.bounding_box(timeout=2000)
                except TypeError:
                    box = btn.first.bounding_box()
                if _on_screen_box(box, 20, 15):
                    return box
        except Exception:
            pass

    # 2) Any hold/press-labelled or #px-captcha control.
    deadline = time.monotonic() + 5.0
    for scope in scopes:
        if time.monotonic() > deadline:
            break
        try:
            btn = scope.locator(
                '#px-captcha button, #px-captcha [role="button"], [role="button"][aria-label*="hold" i], '
                '[aria-label*="hold" i], [aria-label*="press" i], #px-captcha'
            ).filter(visible=True)
            for index in range(min(btn.count(), 3)):
                try:
                    box = btn.nth(index).bounding_box(timeout=2000)
                except TypeError:
                    box = btn.nth(index).bounding_box()
                if _on_screen_box(box, 20, 15):
                    return box
        except Exception:
            pass

    # 3) Fall back to the visible challenge iframe (its middle band is the hold area).
    element = _visible_challenge_frame(page)
    if element is not None:
        try:
            box = element.bounding_box()
            if _on_screen_box(box, 40, 30):
                return box
        except Exception:
            pass
    return None


def _challenge_gone(page, timeout=8.0):
    """Poll briefly for any 'challenge cleared' signal after a hold is released."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if page.is_closed():
                return False
            if _first_visible(page, WALMART_SIGNIN_EMAIL_SELECTORS):
                return True
            u = (page.url or "").lower()
            if "signup" in u or ("identity.walmart.com" not in u and "walmart.com" in u):
                return True
            if not _has_challenge_frame(page):
                return True
        except Exception:
            pass
        try:
            page.wait_for_timeout(400)
        except Exception:
            time.sleep(0.4)
    return False


def _walmart_press_and_hold(page, attempts=2):
    """Try the automated press-and-hold exactly like the Microsoft/Target workers:
    locate the real challenge button, approach from outside, hold for 12-18s with jitter,
    release early once the visible challenge frame is gone."""
    for attempt in range(1, attempts + 1):
        box = _find_challenge_box(page)
        if box is None:
            return False
        x = box["x"] + box["width"] * random.uniform(0.35, 0.65)
        y = box["y"] + box["height"] * random.uniform(0.35, 0.65)
        report_status("captcha_hold",
                      "CAPTCHA attempt %d/%d: pressing and holding the challenge button..." % (attempt, attempts))
        # Approach the button from outside instead of pre-clicking it: a quick press/release
        # registers as a failed hold and resets the progress ring.
        try:
            page.mouse.move(x + random.uniform(60, 150), y + random.uniform(40, 110), steps=random.randint(6, 12))
            _sleep(0.25, 0.6)
            page.mouse.move(x, y, steps=random.randint(6, 12))
            _sleep(0.1, 0.22)
            page.mouse.down()
        except Exception:
            try:
                page.mouse.up()
            except Exception:
                pass
            return False
        started = time.monotonic()
        solved = False
        try:
            while time.monotonic() - started < 18.0:
                # Tiny pointer activity keeps the widget awake without leaving the target.
                if random.random() < 0.45:
                    try:
                        page.mouse.move(x + random.uniform(-1.5, 1.5), y + random.uniform(-1.5, 1.5), steps=2)
                    except Exception:
                        pass
                try:
                    page.wait_for_timeout(400)
                except Exception:
                    time.sleep(0.4)
                # Never release before ~12s: PerimeterX counts a short hold as a failure.
                # Sample the visible challenge FRAME, not the broad captcha selectors: the
                # solved widget often stays attached but hidden, which made every hold look
                # like a failure before.
                if time.monotonic() - started >= 12.0 and not _has_challenge_frame(page):
                    solved = True
                    break
        finally:
            try:
                page.mouse.up()
            except Exception:
                pass
        held = time.monotonic() - started
        report_status("captcha_wait",
                      "CAPTCHA attempt %d/%d released after %.1fs." % (attempt, attempts, held))
        _sleep(1.5, 2.5)
        cleared = bool(solved)
        if not cleared:
            try:
                cleared = _challenge_gone(page, timeout=8.0)
            except RuntimeError:
                # An explicit page-closed signal is classifiable and should surface.
                raise
            except Exception:
                # `log` is not in scope in this helper; skip logging and treat the
                # attempt as not cleared so the outer loop can retry or fall through.
                cleared = False
        if cleared:
            report_status("captcha_cleared", "Verification cleared. Resuming signup...")
            _sleep(1.0, 1.5)
            return True
    return False


def _win_reveal_windows():
    if sys.platform != "win32":
        return False
    try:
        pids = _descendant_pids()
    except Exception:
        return False
    moved = {"n": 0}
    def cb(hwnd, lparam):
        try:
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if int(pid.value) in pids and user32.IsWindowVisible(hwnd):
                user32.ShowWindow(hwnd, 9)
                user32.MoveWindow(hwnd, 60, 60, 1300, 950, True)
                try:
                    user32.SetForegroundWindow(hwnd)
                except Exception:
                    pass
                moved["n"] += 1
        except Exception:
            pass
        return True
    try:
        proc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)(cb)
        user32.EnumWindows(proc, 0)
    except Exception:
        return False
    return moved["n"] > 0


def _element_screen_coords(page, locator):
    try:
        box = locator.bounding_box()
        if not box:
            return None
        m = page.evaluate("() => ({sx: window.screenX, sy: window.screenY, dpr: window.devicePixelRatio||1, oh: window.outerHeight, ih: window.innerHeight, ow: window.outerWidth, iw: window.innerWidth})")
        cx = box["x"] + box["width"] / 2
        cy = box["y"] + box["height"] / 2
        chrome_h = max(0, (m.get("oh") or 0) - (m.get("ih") or 0))
        border = max(0, ((m.get("ow") or 0) - (m.get("iw") or 0)) / 2)
        dpr = m.get("dpr") or 1
        sx = ((m.get("sx") or 0) + border + cx) * dpr
        sy = ((m.get("sy") or 0) + chrome_h + cy) * dpr
        return (int(sx), int(sy))
    except Exception:
        return None


def _win_real_hold(x, y, seconds):
    if sys.platform != "win32":
        return False
    try:
        user32.SetCursorPos(int(x), int(y))
        _sleep(0.1, 0.25)
        user32.mouse_event(0x0002, 0, 0, 0, 0)
        start = time.monotonic()
        while time.monotonic() - start < seconds:
            try:
                user32.SetCursorPos(int(x + random.uniform(-2, 2)), int(y + random.uniform(-2, 2)))
            except Exception:
                pass
            time.sleep(random.uniform(0.12, 0.30))
        user32.mouse_event(0x0004, 0, 0, 0, 0)
        return True
    except Exception:
        try:
            user32.mouse_event(0x0004, 0, 0, 0, 0)
        except Exception:
            pass
        return False


def _log_state(page, log, tag):
    try:
        info = page.evaluate("() => ({webdriver: navigator.webdriver, vis: document.visibilityState, fg: document.hasFocus(), url: location.href})")
    except Exception:
        info = {}
    abck = "?"
    try:
        for c in page.context.cookies():
            if c.get("name") == "_abck":
                v = c.get("value", "") or ""
                abck = "valid" if "~0~" in v else ("invalid" if "~-1~" in v else "present")
                break
        else:
            abck = "absent"
    except Exception:
        pass
    frames = ""
    try:
        frames = " frames=%s" % json.dumps([f.url for f in page.frames])
    except Exception:
        pass
    log("[state:%s] engine=%s webdriver=%s vis=%s focus=%s abck=%s url=%s%s" % (tag, _ENGINE, info.get("webdriver"), info.get("vis"), info.get("fg"), abck, info.get("url"), frames))


def _dump_diag(page, log, tag, task_id=None):
    """Save page HTML + screenshot + frame list so a challenge the worker cannot see
    can be diagnosed from the recordings folder."""
    try:
        out_dir = _get_recordings_dir()
        out_dir.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        token = sanitize_diag_token(task_id or _ACTIVE_TASK_ID)
        html_path = out_dir / ("walmart-diag-%s-%s-%s.html" % (tag, stamp, token))
        try:
            html_path.write_text(page.content(), encoding="utf-8", errors="replace")
            log("diag html: %s" % html_path)
        except Exception as exc:
            log("diag html failed: %s" % exc)
        try:
            png_path = out_dir / ("walmart-diag-%s-%s-%s.png" % (tag, stamp, token))
            page.screenshot(path=str(png_path), timeout=5000, animations="disabled")
            log("diag screenshot: %s" % png_path)
        except Exception as exc:
            log("diag screenshot failed: %s" % exc)
        try:
            log("diag frames: %s" % json.dumps([f.url for f in page.frames]))
        except Exception:
            pass
    except Exception as exc:
        log("diag dump failed: %s" % exc)


_DIAG_DONE = set()


def _dump_diag_once(page, log, tag):
    if tag in _DIAG_DONE:
        return
    _DIAG_DONE.add(tag)
    _dump_diag(page, log, tag)


WALMART_OVERLAY_CLOSE_SELECTORS = [
    'button:has-text("Continue shopping")',
    'button[aria-label="Close dialog"]',
    '[aria-label="Close dialog"]',
    'button[aria-label="Close"]',
    '[aria-label="Close"]',
    '[data-testid="sparky-fab-close"]',
    '[data-testid="fab-close"]',
    'button:has-text("Accept all cookies")',
    'button:has-text("Accept cookies")',
    'button:has-text("Accept and continue")',
]


def _dismiss_walmart_overlays(page, log=None, max_rounds=6):
    """Close popups that cover the page and swallow clicks: the "Continue shopping"
    prompt, health-information consent modals, cookie banners, floating assistant, etc.

    A bot challenge is NOT a popup: when one is present we leave it untouched for the
    captcha solver. Returns True when at least one overlay was dismissed."""
    closed_any = False
    announced = False
    for _round in range(max_rounds):
        # Never click into a challenge widget: its close button would cancel the
        # challenge and its hold button would register as a failed short press.
        try:
            if _has_challenge_frame(page):
                break
        except Exception:
            pass
        hit = None
        # 1) Explicit close/dismiss controls anywhere on the page.
        for sel in WALMART_OVERLAY_CLOSE_SELECTORS:
            try:
                loc = page.locator(sel).filter(visible=True)
                if loc.count() > 0:
                    hit = loc.first
                    break
            except Exception:
                continue
        # 2) Any visible dialog (except the Account sign-in flyout): click its accept/continue/close control.
        if hit is None:
            try:
                dlg = page.locator('[role="dialog"]').filter(visible=True)
                dlg_count = dlg.count()
                for idx in range(min(dlg_count, 5)):
                    inner = dlg.nth(idx)
                    try:
                        if inner.locator('[data-testid="sign-in"]').count() > 0:
                            continue
                    except Exception:
                        pass
                    for sel in ['button:has-text("Accept")', 'button:has-text("I Agree")',
                                'button:has-text("Agree")', 'button:has-text("Continue")',
                                'button:has-text("Got it")', 'button:has-text("Close")',
                                'button[aria-label*="close" i]']:
                        try:
                            b = inner.locator(sel).filter(visible=True)
                            if b.count() > 0:
                                hit = b.first
                                break
                        except Exception:
                            continue
                    if hit is not None:
                        break
            except Exception:
                pass
        if hit is None:
            break
        if not announced:
            announced = True
            report_status("overlay", "Dismissing page popup so clicks reach the page...")
        try:
            human_move_and_click(page, hit)
            closed_any = True
            if log:
                log("overlay dismissed")
        except Exception:
            if log:
                log("overlay dismiss attempt failed")
        _sleep(0.6, 1.2)
    return closed_any


def _warmup(page, log, window_ctrl=None, fast_warmup=False, warmup_max_seconds=None):
    """Recorded arrival path: open google.com, glance at it, then go straight to
    walmart.com and perform the recorded homepage gestures before Account.

    Mirrors the source recording (recordings/google-recording-*.txt): ~5s on the
    search engine, a DIRECT navigation to https://www.walmart.com/ (no search, no
    organic-result click), then ~14s of homepage gestures (body click, short
    scrolls, close the floating assistant, pause the carousel) -- about 20s in
    total, instead of a multi-minute multi-site browse. Every step is best-effort
    (failures are logged and skipped); only
    browser-closed errors propagate.
    """

    start = time.monotonic()
    # The whole arrival stays inside a short, randomized budget (recording: ~20s).
    scale = 0.7 if fast_warmup else 1.0
    cap = 35.0
    if warmup_max_seconds is not None:
        try:
            cap = max(12.0, float(warmup_max_seconds))
        except (TypeError, ValueError):
            pass
    report_status("warmup", "Warming up session (google.com -> walmart.com, ~%.0fs)... " % (18 * scale))

    ENGINE = {
        "name": "google",
        "url": "https://www.google.com",
    }
    CONSENT_SELECTORS = [
        '#L2AGLb', 'button:has-text("I agree")', 'button:has-text("Accept all")',
        'button:has-text("Accept")', 'button:has-text("Agree")', 'button:has-text("Got it")',
    ]

    def budget_left():
        return cap - (time.monotonic() - start)

    def guard_captcha():
        if not _captcha_present(page):
            return
        log("captcha detected during warmup; handling...")
        try:
            _handle_captcha(page, log, window_ctrl)
        except RuntimeError as exc:
            msg = (str(exc) or "").lower()
            if "closed" in msg or "window was closed" in msg:
                raise
            log("warmup captcha handler error: %s" % exc)
        except Exception as exc:
            log("warmup captcha handler error: %s" % exc)

    def dismiss_consent():
        _dismiss_walmart_overlays(page, log)
        for sel in CONSENT_SELECTORS:
            try:
                loc = page.locator(sel).filter(visible=True)
                if loc.count() > 0:
                    human_move_and_click(page, loc.first)
                    _sleep(0.8, 1.6)
                    break
            except Exception:
                continue
        _dismiss_walmart_overlays(page, log)

    def body_click():
        """Recorded gesture (12.1s): click bare page chrome. It focuses the page
        without navigating anywhere."""
        node = _first_visible(page, ['[data-testid="maincontent"]'])
        if node is None:
            return
        try:
            human_move_and_click(page, node)
            _sleep(0.3, 0.8)
        except Exception:
            pass

    def pause_carousel():
        """Recorded gesture (18.2s): pause the rotating homepage carousel."""
        btn = _first_visible(page, ['button[aria-label="Pause carousel"]'])
        if btn is None:
            return
        try:
            human_move_and_click(page, btn)
            _sleep(0.4, 1.0)
        except Exception:
            pass

    # 1) Open google.com and glance at it. The recording typed nothing here.
    try:
        page.goto(ENGINE["url"], wait_until="domcontentloaded", timeout=45000)
    except Exception as exc:
        log("search engine goto error (%s): %s" % (ENGINE["name"], exc))
    _sleep(3.5 * scale, 6.0 * scale)
    dismiss_consent()
    guard_captcha()

    # 2) Direct navigation to walmart.com carrying google.com as the referrer.
    #    The recording went straight to the site; it never clicked a search result.
    _navigate_with_referrer(page, "https://www.walmart.com/", log,
                            referrer="https://www.google.com/")
    _sleep(1.2, 2.4)
    _dismiss_walmart_overlays(page, log)
    guard_captcha()

    # 3) The recorded homepage gestures, compressed into a few seconds.
    body_click()
    for _ in range(random.randint(2, 3)):
        if budget_left() <= 1.0:
            break
        human_scroll(page, 1)
        _sleep(0.35, 0.9)
    # Closing the floating assistant is what the recording did at 13.9s; the
    # overlay dismisser already owns the sparky-fab close button.
    _dismiss_walmart_overlays(page, log)
    for _ in range(random.randint(1, 2)):
        if budget_left() <= 1.0:
            break
        human_scroll(page, 1)
        _sleep(0.35, 0.9)
    if budget_left() > 1.0:
        pause_carousel()
    guard_captcha()
    _sleep(0.6, 1.4)
    report_status("warmup", "Warmup complete (~%.1fs)." % (time.monotonic() - start))


def _handle_captcha(page, log, window_ctrl=None):
    """Solve a press-and-hold challenge without ever revealing the window on its own.

    The scripted holds run while the browser is parked off-screen; the window only goes on
    screen when the user clicks Show Browser (the controller honours that one-shot signal).
    A real-mouse hold is tried only if the window is already visible, and the window is
    parked again once the challenge clears. Every terminal outcome is logged as
    challenge_outcome (cleared_auto / cleared_real / cleared_manual / failed)."""
    if not _captcha_present(page):
        return True
    if not _has_challenge_frame(page):
        # Broad selectors matched (e.g., a solved-but-hidden widget or the challenge is
        # still mounting); nothing interactive is on screen to solve. The overlay
        # dismisser refuses to touch challenge selectors, so leave it for the next pass.
        log("captcha broad-detect with no visible challenge yet; skipping this pass")
        _dump_diag_once(page, log, "captcha-broaddetect")
        return True
    _log_state(page, log, "challenge-start")
    report_status("captcha_detected", "Bot challenge detected - attempting automated press-and-hold...")

    def _post_challenge_dwell():
        """Idle after the challenge clears before touching the page again.

        A bot that resumes the instant the hold releases tells the detector the hold
        was scripted; a person pauses to see what happened. Dwell is randomized and
        accompanied by idle pointer drift and a scroll so the pause is not inert."""
        secs = random.uniform(5.0, 15.0)
        report_status("post_challenge_dwell",
                      "Challenge cleared - pausing %.1fs before continuing..." % secs)
        deadline = time.monotonic() + secs
        while time.monotonic() < deadline:
            _settle_pointer(page)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            _sleep(min(1.5, remaining), min(2.5, remaining + 0.5))
        human_scroll(page, random.randint(1, 2))
        _sleep(0.8, 2.0)

    # Round 1: automated holds via the browser input pipeline (works while hidden).
    if _walmart_press_and_hold(page, attempts=2):
        _log_state(page, log, "cleared-auto")
        log("challenge_outcome=cleared_auto")
        _post_challenge_dwell()
        return True

    # Round 2: real win32 mouse hold, but only while the user already has the window on
    # screen -- the hold is coordinate-based, so it means nothing for a parked window.
    if sys.platform == "win32" and (window_ctrl is None or not window_ctrl.is_hidden):
        if _real_hold_once(page, log):
            log("challenge_outcome=cleared_real")
            _post_challenge_dwell()
            return True

    # Never reveal the browser on our own: it stays parked off-screen until the user
    # clicks Show Browser, so a hidden run never pops a window onto the desktop.
    report_status("captcha_manual",
                  "Action needed - click Show Browser and complete the press-and-hold "
                  "challenge; the window hides itself again once it clears...")
    manual_deadline = time.monotonic() + 300
    next_auto_hold = time.monotonic() + 30
    while time.monotonic() < manual_deadline:
        try:
            if page.is_closed():
                raise RuntimeError("Browser window was closed during verification.")
            if not _has_challenge_frame(page):
                report_status("captcha_cleared", "Verification cleared. Resuming signup...")
                _log_state(page, log, "cleared-manual")
                log("challenge_outcome=cleared_manual")
                _sleep(1.0, 1.5)
                if page.is_closed():
                    raise RuntimeError("Browser window was closed right after the challenge cleared.")
                if window_ctrl is not None:
                    window_ctrl.hide()
                return True
        except RuntimeError:
            raise
        except Exception:
            pass
        # Nobody is at the keyboard while the window is still parked, so keep trying the
        # scripted hold. Once the user has the window on screen, leave the mouse alone so
        # their own press-and-hold is not hijacked.
        if (window_ctrl is None or window_ctrl.is_hidden) and time.monotonic() >= next_auto_hold:
            next_auto_hold = time.monotonic() + 45
            if _walmart_press_and_hold(page, attempts=1):
                log("challenge_outcome=cleared_auto")
                _post_challenge_dwell()
                return True
        try:
            page.wait_for_timeout(500)
        except Exception:
            time.sleep(0.5)
    if window_ctrl is not None:
        window_ctrl.hide()
    log("challenge_outcome=failed")
    raise RuntimeError("Walmart verification timed out waiting for manual completion.")


def _real_hold_once(page, log):
    """One win32 real-mouse press-and-hold at the challenge button's screen coordinates."""
    if sys.platform != "win32":
        return False
    try:
        loc = _first_visible(page, ['#sign-in-widget', '#px-captcha', '.px-captcha',
                                    '[aria-label*="hold" i]', '[role="button"][aria-label*="hold" i]',
                                    'text=/Activate and hold/i'])
        if not loc:
            return False
        coords = _element_screen_coords(page, loc)
        if not coords or coords[0] <= 0 or coords[1] <= 0:
            return False
        report_status("captcha_hold", "Trying real mouse press-and-hold at %s,%s..." % coords)
        _win_real_hold(coords[0], coords[1], random.uniform(13.0, 17.0))
        _sleep(2.0, 3.5)
        if not _has_challenge_frame(page):
            report_status("captcha_cleared", "Challenge cleared (real input).")
            _log_state(page, log, "cleared-real")
            return True
    except Exception as exc:
        log("real-hold error: %s" % exc)
    return False


def _solve_captcha_until(page, done_fn, log, timeout=90, window_ctrl=None):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            if done_fn():
                return True
            if _captcha_present(page):
                _handle_captcha(page, log, window_ctrl)
                _sleep(1.2, 2.2)
                continue
        except RuntimeError:
            raise
        except Exception:
            pass
        _safe_wait(page, 1200)
    return bool(done_fn())


WALMART_SIGNIN_EMAIL_SELECTORS = [
    'input[name="Phone number or email (required)"]',
    'input[name*="Phone number or email" i]',
    'input[autocomplete="username"]',
]

# Top-right header toggle ("Sign In / Account") that opens or closes the Account flyout.
# Its visible text contains "Sign In", so generic :has-text("Sign in") matches this toggle
# and must NEVER be used to locate the inner flyout sign-in link.
WALMART_HEADER_ACCOUNT_SELECTORS = [
    '[data-automation-id="headerSignIn"]',
    '[data-testid="account-menu-button"]',
    '[data-testid="logged-in-account-button-name"]',
    'a:has([data-automation-id="headerSignIn"])',
    'button:has([data-automation-id="headerSignIn"])',
    'a:has-text("Account")',
    'button:has-text("Account")',
]

# Actual Sign-In action inside the open Account flyout (navigates to identity.walmart.com).
WALMART_FLYOUT_SIGNIN_SELECTORS = [
    '[data-testid="sign-in"]',
    'a:has-text("Sign in or create account")',
    'button:has-text("Sign in or create account")',
    'a[href*="identity.walmart.com"]:not(:has([data-automation-id="headerSignIn"]))',
    'a[href*="/account/login"]:not(:has([data-automation-id="headerSignIn"]))',
]


def _chrome_error_info(page):
    """Return (error_code, failed_url) when the page is on a Chromium network error screen."""
    try:
        cur_url = page.url or ""
    except Exception:
        return (None, "")
    if not cur_url.lower().startswith(("chrome-error://", "about:neterror")):
        return (None, "")
    err_code = "ERR_NETWORK_FAILED"
    failed_url = ""
    try:
        data = page.evaluate(
            "() => {"
            "  const bodyText = (document.body && document.body.innerText) || '';"
            "  const codeNode = document.querySelector('.error-code, #error-information-popup-content .error-code');"
            "  const codeText = (codeNode && codeNode.textContent) || '';"
            "  const urlNode = document.querySelector('strong, # main-message strong');"
            "  const urlText = (urlNode && urlNode.textContent) || '';"
            "  return { bodyText: bodyText.slice(0, 1200), codeText: codeText.trim(), urlText: urlText.trim() };"
            "}"
        ) or {}
        m_code = re.search(r"\b(ERR_[A-Z0-9_]+)\b", (data.get("codeText") or "") + " " + (data.get("bodyText") or ""))
        if m_code:
            err_code = m_code.group(1)
        u_txt = data.get("urlText") or ""
        if u_txt.startswith("http"):
            failed_url = u_txt
        else:
            m_url = re.search(r"(https?://[^\s'\"]+)", data.get("bodyText") or "")
            if m_url:
                failed_url = m_url.group(1)
    except Exception:
        pass
    return (err_code, failed_url)


def _on_walmart_signin_page(page):
    url = (page.url or "").lower()
    return ("identity.walmart.com" in url
            or "/account/login" in url
            or "/account/signup" in url)


def _wait_for_flyout_signin(page, timeout=2.6):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        item = _first_visible(page, WALMART_FLYOUT_SIGNIN_SELECTORS)
        if item:
            return item
        _safe_wait(page, 250)
    return _first_visible(page, WALMART_FLYOUT_SIGNIN_SELECTORS)


def _extract_dom_signin_href(page):
    try:
        loc = page.locator('[data-testid="sign-in"], a[href*="identity.walmart.com"], a[href*="/account/login"]')
        cnt = loc.count()
        for idx in range(min(cnt, 6)):
            href = (loc.nth(idx).get_attribute("href") or "").strip()
            if href and ("identity.walmart.com" in href or "/account/login" in href):
                return urllib.parse.urljoin(page.url or "https://www.walmart.com/", href)
    except Exception:
        pass
    return ""


def _open_signin_and_wait(page, log, timeout=150, window_ctrl=None, initial_signin_url=""):
    deadline = time.monotonic() + timeout
    last_click = 0.0
    nav_attempts = 0
    net_error_retries = 0
    http2_errors = 0
    saved_href = initial_signin_url or ""

    if saved_href and not _on_walmart_signin_page(page):
        try:
            log("opening initial sign-in URL: %s" % saved_href)
            # Arrive at the sign-in URL as if clicked from within walmart.com rather
            # than a scripted direct navigation (empty referrer reads as a paste/link).
            _navigate_with_referrer(page, saved_href, log)
        except Exception as exc:
            log("initial sign-in goto error: %s" % exc)

    while time.monotonic() < deadline:
        if _first_visible(page, WALMART_SIGNIN_EMAIL_SELECTORS):
            return True

        err_code, failed_url = _chrome_error_info(page)
        if err_code:
            target = saved_href or failed_url or "https://www.walmart.com/account/login"
            log("chrome network error on sign-in (%s) target=%s retry=%d" % (err_code, target, net_error_retries + 1))
            if err_code == "ERR_HTTP2_PROTOCOL_ERROR":
                http2_errors += 1
                if http2_errors >= 2:
                    raise _Http2ProtocolError(
                        "Proxy triggered %s connecting to Walmart sign-in (%s)." % (err_code, target),
                        saved_href=target
                    )
            net_error_retries += 1
            if net_error_retries > 2:
                raise RuntimeError("Proxy connection failed (%s) while opening Walmart sign-in." % err_code)
            report_status("proxy_warn", "Sign-in navigation hit %s; retrying..." % err_code)
            _sleep(1.0, 2.0)
            try:
                # Same treatment as the initial open: arrive via referrer so the retry
                # does not read as a scripted re-navigation.
                _navigate_with_referrer(page, target, log)
            except Exception as exc:
                log("network-error recovery goto failed: %s" % exc)
                if err_code == "ERR_HTTP2_PROTOCOL_ERROR":
                    raise _Http2ProtocolError(
                        "Proxy triggered %s connecting to Walmart sign-in (%s)." % (err_code, target),
                        saved_href=target
                    )
            continue

        if _has_challenge_frame(page):
            _handle_captcha(page, log, window_ctrl)
            _sleep(1.2, 2.2)
            continue
        on_identity = _on_walmart_signin_page(page)
        if not on_identity and (time.monotonic() - last_click) > 4:
            if not saved_href:
                saved_href = _extract_dom_signin_href(page)
            # Check if the flyout's Sign-In item is already open before touching the header
            # toggle (clicking headerSignIn while the flyout is open closes it!).
            item = _first_visible(page, WALMART_FLYOUT_SIGNIN_SELECTORS)
            if item is None:
                _dismiss_walmart_overlays(page, log)
                if _has_challenge_frame(page):
                    continue
                try:
                    page.mouse.wheel(0, -1000)
                except Exception:
                    pass
                _sleep(0.2, 0.45)
                item = _first_visible(page, WALMART_FLYOUT_SIGNIN_SELECTORS)
            if item is None:
                header = _first_visible(page, WALMART_HEADER_ACCOUNT_SELECTORS)
                if header:
                    report_status("account_nav", "Opening the account menu...")
                    try:
                        human_move_and_click(page, header)
                    except Exception as exc:
                        log("header click error: %s" % exc)
                    item = _wait_for_flyout_signin(page, 2.6)
                    if item is None:
                        try:
                            header.evaluate("el => el.click()")
                        except Exception:
                            pass
                        item = _wait_for_flyout_signin(page, 1.5)

            last_click = time.monotonic()
            nav_attempts += 1
            if item is not None:
                try:
                    href = item.get_attribute("href") or ""
                    if href:
                        saved_href = urllib.parse.urljoin(page.url or "https://www.walmart.com/", href)
                except Exception:
                    pass
                report_status("account_nav", "Clicking Sign in / Create account...")
                try:
                    if nav_attempts <= 2:
                        human_move_and_click(page, item)
                    elif nav_attempts == 3:
                        item.evaluate("el => el.click()")
                    elif saved_href:
                        log("fallback goto sign-in href on attempt %d: %s" % (nav_attempts, saved_href))
                        _navigate_with_referrer(page, saved_href, log)
                    else:
                        _navigate_with_referrer(page, "https://www.walmart.com/account/login", log)
                except Exception as exc:
                    log("sign-in item click error (attempt %d): %s" % (nav_attempts, exc))

                # Allow cross-origin redirect to identity.walmart.com over slower proxies
                # before treating the click as swallowed.
                wait_end = time.monotonic() + 6.5
                navigated = False
                while time.monotonic() < wait_end:
                    err_c, _ = _chrome_error_info(page)
                    if (err_c
                            or _on_walmart_signin_page(page)
                            or _first_visible(page, WALMART_SIGNIN_EMAIL_SELECTORS)
                            or _has_challenge_frame(page)):
                        navigated = True
                        break
                    _safe_wait(page, 350)
                if not navigated:
                    log("sign-in click attempt %d had no visible effect (url=%s); dismissing overlays and retrying"
                        % (nav_attempts, page.url))
                    _dump_diag_once(page, log, "signin-noeffect")
                    _dismiss_walmart_overlays(page, log)
            elif nav_attempts >= 2:
                fallback_url = saved_href or _extract_dom_signin_href(page) or "https://www.walmart.com/account/login"
                report_status("account_nav", "Clicking Sign in / Create account...")
                log("flyout unavailable on attempt %d; navigating via sign-in URL: %s" % (nav_attempts, fallback_url))
                _navigate_with_referrer(page, fallback_url, log)
            else:
                log("account flyout sign-in item did not appear; dismissing overlays and retrying")
                _dump_diag_once(page, log, "flyout-noopen")
                _dismiss_walmart_overlays(page, log)
        _safe_wait(page, 1000)
    return bool(_first_visible(page, WALMART_SIGNIN_EMAIL_SELECTORS))

def _seed_context_cookies(context, geo):
    """Give the context a plausible, aged cookie/permission history.

    Two things matter here: cookies that already carry a far-future expiry (a profile
    that has genuinely held session cookies for a while), and a geolocation grant that
    agrees with the proxy's own location. A context with no cookies at all, or one whose
    Geolocation API answers a different city than the exiting IP, is a mismatch the
    detector can read directly."""
    now = int(time.time())
    # A cookie created "months ago" and still valid. The expiry is pushed far enough out
    # that it survives the run, which is what an aged profile naturally looks like.
    aged_expiry = now + random.randint(60 * 60 * 24 * 20, 60 * 60 * 24 * 120)
    # Values are plausible first-party data, not empty strings: an empty cookie value is
    # unusual in the wild. Only NON-signed cookies are set here -- ak_bmsc/bm_sv are
    # Akamai/PerimeterX signed values that Walmart validates, so fabricating them can
    # fail. These four are the ones a returning visitor simply carries.
    cookies = [
        {"name": "walmart.cid", "domain": ".walmart.com", "path": "/",
         "value": "%08x" % random.randrange(0x0FFFFFFF),
         "expires": aged_expiry, "secure": True, "sameSite": "Lax"},
        {"name": "wmt_locale", "domain": ".walmart.com", "path": "/",
         "value": "en-US", "expires": aged_expiry, "secure": True, "sameSite": "Lax"},
        {"name": "_pxhide", "domain": ".walmart.com", "path": "/",
         "value": "false", "expires": aged_expiry, "sameSite": "Lax"},
    ]
    try:
        context.add_cookies(cookies)
    except Exception:
        pass


def _grant_geolocation(page, geo):
    """Make the browser's Geolocation API agree with where the proxy actually exits.

    On the Firefox/invisible engine the geolocation override is applied natively by
    the launcher (proxy-aware), so the Chrome-only CDP call below is skipped. It is
    kept, guarded, for the Chromium fallback path. Failure is non-fatal either way:
    nothing in the signup requires the permission, this is purely about internal
    consistency.
    """
    try:
        lat = float(geo.get("lat"))
        lon = float(geo.get("lon"))
    except (TypeError, ValueError):
        return
    try:
        page.context.grant_permissions(["geolocation"], origin="https://www.walmart.com")
    except Exception:
        pass
    # Chrome-only: CDP geolocation override. invisible_playwright (Firefox) has no
    # CDP session, so this is attempted only when the engine supports it.
    if _ENGINE == "chromium":
        try:
            page.context.new_cdp_session(page).send(
                "Emulation.setGeolocationOverride",
                {"latitude": lat, "longitude": lon,
                 "accuracy": random.randint(20, 250)},
            )
        except Exception:
            pass


def _navigate_with_referrer(page, url, log, referrer="https://www.walmart.com/"):
    """Reach a Walmart URL the way a person does: as a click from a page that is
    already open, carrying a believable referrer.

    A scripted flow that hard-navigates to the sign-in/signup URL has no referrer
    (or an empty one), which reads as a direct link or a paste. Setting the Referer
    header on a same-site navigation and, when possible, clicking the link from the
    homepage, makes the arrival look like it came from within the site. During the
    warmup arrival the referrer is the search engine instead (Google), matching
    the recorded google.com -> walmart.com hop. Falls back to a plain goto if the
    referral approach fails, so this is strictly additive."""
    try:
        try:
            page.context.set_extra_http_headers({"Referer": referrer})
        except Exception:
            pass
        page.goto(url, wait_until="domcontentloaded", timeout=45000)
        # Referer header is per-context; drop it after the first navigation so it
        # does not leak into later cross-origin hops where it could look wrong.
        try:
            page.context.set_extra_http_headers({})
        except Exception:
            pass
    except Exception as exc:
        log("referrer navigation error (%s); falling back to plain goto" % exc)
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=45000)
        except Exception as exc2:
            log("fallback navigation error: %s" % exc2)


def _run_flow(page, email, password, first_name, last_name, sms_endpoint, warmup_enabled, log,
              otp_endpoint=None, imap_config=None, window_ctrl=None, max_phone_swaps=1,
              skip_warmup=False, initial_signin_url="", fast_warmup=False,
              warmup_max_seconds=None, name_retry_on_velocity=False,
              retry_same_email_on_block=False, geo_info=None):
    order_id = ""
    verified_phone = None
    try:
        # Seeded first-party cookies and a geolocation override that matches the proxy's
        # own location. Done before any navigation so the very first request to
        # walmart.com already carries a plausible cookie history.
        _seed_context_cookies(page.context, geo_info or {})
        _grant_geolocation(page, geo_info or {})
        if warmup_enabled and not skip_warmup:
            report_status("landing", "Opening google.com then walmart.com (recorded arrival)...")
            try:
                _warmup(page, log, window_ctrl, fast_warmup=fast_warmup, warmup_max_seconds=warmup_max_seconds)
                report_status("landing", "Arrival complete; continuing to sign-in...")
                # Short handoff only: the homepage engagement the recording showed
                # already happened inside _warmup.
                _sleep(0.6, 1.6)
            except RuntimeError as exc:
                # "Browser window was closed." means the user or the task ended the
                # run; that must keep propagating. Anything else is a warmup failure
                # (worker bug, navigation hiccup, unresolved overlay) and a broken
                # warmup must never kill an otherwise-good signup attempt -- the
                # page is already on walmart.com, so proceed straight to sign-in.
                try:
                    closed = page.is_closed()
                except Exception:
                    closed = False
                msg = (str(exc) or "").lower()
                if closed or "window was closed" in msg or "browser window was closed" in msg:
                    raise
                log("warmup failed (%s); continuing to signup without it" % exc)
                report_status("landing", "Warmup skipped (%s); proceeding to signup..." % exc)
        elif not initial_signin_url:
            report_status("landing", "Navigating to https://www.walmart.com ...")
            _navigate_with_referrer(page, "https://www.walmart.com", log)
            _sleep(2.0, 4.0)
            _dismiss_walmart_overlays(page, log)
        _log_state(page, log, "after-landing")

        report_status("account_nav", "Opening Sign in / Create account...")
        _dismiss_walmart_overlays(page, log)
        if not _open_signin_and_wait(page, log, 120, window_ctrl, initial_signin_url=initial_signin_url):
            raise RuntimeError("Sign-in email field did not appear (bot challenge not cleared).")

        em = field(page, [r"Phone number or email"], ['input[name="Phone number or email (required)"]'])
        if not em:
            raise RuntimeError("Could not find the email input.")
        report_status("email", "Entering email (%s)..." % email)
        # Recorded gesture: the user paused with the pointer held on the email
        # field before typing. Replicate with a randomized hold + micro-drift.
        _hold_on_element(page, em, hold_min=0.8, hold_max=2.2)
        type_and_verify(page, em, email, "Email")
        _sleep(0.3, 0.8)
        # Recorded gesture: the pointer hovered the "Walmart Business" link
        # (a read-it-later glance) just before the Continue click. Best-effort.
        try:
            biz = page.locator('text=/Walmart Business/i').first
            if biz.is_visible():
                biz.hover(timeout=1500)
                _sleep(0.5, 1.1)
        except Exception:
            pass
        cont = _first_visible(page, ['#login-continue-button', 'button:has-text("Continue")'])
        if cont:
            human_move_and_click(page, cont)

        if not _solve_captcha_until(page, lambda: "signup" in (page.url or "").lower(), log, 60, window_ctrl):
            if _wait_url(page, "login", 3) and _first_visible(page, ['input[type="password"]', 'input[name="password" i]']):
                raise RuntimeError("Email already has a Walmart account (login shown instead of signup).")
            raise RuntimeError("Signup page did not load after entering email.")
        _sleep(1.0, 2.0)

        report_status("sms_number", "Requesting a phone number from the SMS provider...")
        order_id, phone_digits = request_sms_number(sms_endpoint, service="walmart")
        phone = re.sub(r"\D", "", phone_digits)
        if len(phone) == 11 and phone.startswith("1"):
            phone = phone[1:]
        report_status("sms_number", "Got number ***-***-%s. Filling the signup form..." % phone[-4:])

        _fill_form(page, first_name, last_name, phone, password, log=log, email=email)
        # Post-password beat: hide the password (done inside _fill_form), flip the
        # marketing checkbox twice, scan the form up and down, then submit. This
        # replaces the old inert pause so the gap is filled with visible gestures
        # instead of dead sleeps.
        _review_form_before_submit(page, log=log)

        # Submit Create Account:
        # - On phone-specific rejections (e.g. PHONE_VELOCITY_CHECK_INKIRU_FAILED), cancel the bad
        #   SMS order, request replacement numbers (max_phone_swaps), retype the phone, and resubmit.
        # - On non-phone soft blocks, retry ONCE with a changed last name; the queue handles
        #   further retries on rotated proxies.
        max_name_retries = 1
        phone_swaps = 0
        name_retries = 0
        submit_num = 0
        max_submits = 1 + max_phone_swaps + max_name_retries
        while submit_num < max_submits:
            submit_num += 1
            report_status("submit", "Clicking Create Account (try %d)..." % submit_num)
            body = _submit_create(page, log, window_ctrl)
            log("signup body try %d: %s" % (submit_num, json.dumps(body)[:1000]))
            outcome, detail = _signup_outcome(body)
            log("submit_outcome_detail outcome=%s detail=%s" % (outcome, detail))
            report_status("signup_result", "try %d -> %s (%s)" % (submit_num, outcome, detail))

            if outcome in ("success", "otp"):
                log("retry_decision=proceed outcome=%s" % outcome)
                verified_phone = phone_digits
                if not _verify_chain(page, email, otp_endpoint, imap_config, sms_endpoint,
                                     order_id, phone, window_ctrl, log):
                    raise RuntimeError("Walmart verification chain did not complete.")
                finish_sms_order(sms_endpoint, order_id)
                order_id = ""
                break
            if outcome == "email_exists":
                log("retry_decision=fail_email_exists detail=%s" % detail)
                raise RuntimeError("Email already has a Walmart account (%s)." % detail)
            if outcome == "velocity":
                if name_retry_on_velocity and name_retries < max_name_retries:
                    name_retries += 1
                    new_last = _diff_name(last_name, LAST_NAMES)
                    log("retry_decision=name_retry_on_velocity reason=%s retry=%d/%d"
                        % (detail, name_retries, max_name_retries))
                    report_status("retry_name", "Velocity flag -> changing last name to %s (test), retry %d/%d..."
                                  % (new_last, name_retries, max_name_retries))
                    _retype_names(page, None, new_last)
                    last_name = new_last
                    _sleep(0.6, 1.2)
                    continue
                if retry_same_email_on_block:
                    log("retry_decision=hard_block_retry_same_email reason=%s" % detail)
                    log("cooldown reason=velocity duration_s=%d" % _PHONE_RETRY_COOLDOWN_S)
                    report_status("retry_phone",
                                  "Velocity flag (%s); cooling down %ds then retrying same email (test)..."
                                  % (detail, _PHONE_RETRY_COOLDOWN_S))
                    _safe_wait(page, _PHONE_RETRY_COOLDOWN_S * 1000)
                    continue
                log("retry_decision=hard_block reason=%s" % detail)
                report_status("retry_phone",
                              "Velocity flag on this session (%s); abandoning attempt "
                              "instead of swapping numbers." % detail)
                _raise_hard_block(email, "PHONE_VELOCITY_CHECK_INKIRU_FAILED")
            if outcome == "phone_rejected":
                if order_id:
                    cancel_sms_order(sms_endpoint, order_id)
                    order_id = ""
                if phone_swaps < max_phone_swaps:
                    phone_swaps += 1
                    log("retry_decision=phone_swap reason=%s swap=%d/%d"
                        % (detail, phone_swaps, max_phone_swaps))
                    report_status("retry_phone",
                                  "Phone rejected (%s) -> requesting a fresh SMS number (%d/%d)..."
                                  % (detail, phone_swaps, max_phone_swaps))
                    order_id, phone_digits = request_sms_number(sms_endpoint, service="walmart")
                    phone = re.sub(r"\D", "", phone_digits)
                    if len(phone) == 11 and phone.startswith("1"):
                        phone = phone[1:]
                    report_status("sms_number", "Got replacement number ***-***-%s. Updating phone..." % phone[-4:])
                    banner = _hard_block_banner(page)
                    if banner:
                        log("retry_decision=hard_block reason=%s" % banner)
                        _raise_hard_block(email, banner)
                    if _captcha_present(page):
                        _handle_captcha(page, log, window_ctrl)
                    report_status("retry_phone",
                                  "Phone rejected (%s) -> cooling down %ds before retry %d/%d..."
                                  % (detail, _PHONE_RETRY_COOLDOWN_S, phone_swaps, max_phone_swaps))
                    log("cooldown reason=phone_rejected duration_s=%d" % _PHONE_RETRY_COOLDOWN_S)
                    _safe_wait(page, _PHONE_RETRY_COOLDOWN_S * 1000)
                    _retype_phone(page, phone)
                    _sleep(0.8, 1.5)
                    continue
                log("retry_decision=give_up_phone reason=%s swaps=%d" % (detail, phone_swaps))
                raise RuntimeError("SMS phone number rejected by Walmart (%s) after %d numbers."
                                   % (detail, phone_swaps + 1))
            if outcome == "softblock":
                if name_retries < max_name_retries:
                    name_retries += 1
                    new_last = _diff_name(last_name, LAST_NAMES)
                    log("retry_decision=name_retry reason=%s retry=%d/%d"
                        % (detail, name_retries, max_name_retries))
                    report_status("retry_name", "Soft block -> changing last name to %s, retry %d/%d..."
                                  % (new_last, name_retries, max_name_retries))
                    _retype_names(page, None, new_last)
                    last_name = new_last
                    _sleep(0.6, 1.2)
                    continue
                log("retry_decision=give_up_softblock reason=%s" % detail)
                raise RuntimeError("Soft-blocked on both tries (original name and changed last name): %s" % detail)
            # The hard "Unfortunately, we can't create your account." banner: stop immediately,
            # do not resubmit the same email (unless retrySameEmailOnBlock is enabled for testing).
            banner = _hard_block_banner(page)
            if banner:
                if retry_same_email_on_block:
                    log("retry_decision=hard_block_retry_same_email reason=%s" % banner)
                    log("cooldown reason=hard_block duration_s=%d" % _PHONE_RETRY_COOLDOWN_S)
                    report_status("retry_phone",
                                  "Hard block banner (%s); cooling down %ds then retrying same email (test)..."
                                  % (banner, _PHONE_RETRY_COOLDOWN_S))
                    _safe_wait(page, _PHONE_RETRY_COOLDOWN_S * 1000)
                    continue
                log("retry_decision=hard_block reason=%s" % banner)
                raise RuntimeError("Walmart refused account creation: %s" % banner)
            # Signup request may have navigated straight to verification without a parsed body.
            if "signup" not in (page.url or "").lower():
                log("retry_decision=proceed_verify url=%s" % (page.url or ""))
                verified_phone = phone_digits
                if not _verify_chain(page, email, otp_endpoint, imap_config, sms_endpoint,
                                     order_id, phone, window_ctrl, log):
                    raise RuntimeError("Walmart verification chain did not complete.")
                finish_sms_order(sms_endpoint, order_id)
                order_id = ""
                break
            log("retry_decision=fail_unknown outcome=%s detail=%s" % (outcome, detail))
            raise RuntimeError("Signup failed: %s (%s)" % (outcome, detail))
        else:
            raise RuntimeError("Walmart signup was soft-blocked and no retry succeeded.")

        if not verified_phone:
            raise RuntimeError("Signup did not reach a verified state.")
        report_credentials(password=password, phone=verified_phone)
        report_status("account_created", "Walmart account created for %s (phone ***-***-%s)!" % (email, verified_phone[-4:]))
        if warmup_enabled:
            report_status("warmup", "Brief post-signup warmup...")
            human_scroll(page, 2)
            _sleep(2.0, 3.5)
        report_status("completed", "Walmart account setup completed for %s!" % email)
        return True
    finally:
        if order_id:
            cancel_sms_order(sms_endpoint, order_id)

def _firefox_steel_prefs():
    """Firefox prefs that keep a hidden/parked browser behaving like a foreground one
    and suppress onboarding/password-save prompts. Mirrors the Outlook worker."""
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
        # Keep the parked (off-screen) window rendering like a foreground one so the
        # press-and-hold CAPTCHA animation is not throttled.
        "widget.windows.window_occlusion_tracking.enabled": False,
        "widget.windows.window_occlusion_tracking.max_optimized_window_size": 0,
        "widget.windows.window_occlusion_tracking.min_optimized_window_size": 0,
        "dom.min_background_timeout_value": 4,
        "dom.timeout.enable_budget_timer_throttling": False,
        "dom.timeout.background_throttling_max_budget": -1,
    }


def _detect_local_iana_timezone():
    """Best-effort local IANA timezone, used when the proxy egress geo lookup fails."""
    try:
        tz_env = os.environ.get("TZ", "").strip()
        if tz_env and "/" in tz_env:
            return tz_env
        offset_sec = -time.altzone if (time.daylight and time.localtime().tm_isdst > 0) else -time.timezone
        offset_hr = round(offset_sec / 3600)
        return {
            -5: "America/New_York", -4: "America/New_York", -6: "America/Chicago",
            -7: "America/Denver", -8: "America/Los_Angeles", -9: "America/Anchorage",
            -10: "Pacific/Honolulu", 0: "UTC",
        }.get(offset_hr, "America/New_York")
    except Exception:
        return "America/New_York"


def _seed_for(email):
    """Stable integer fingerprint seed derived from the account email.

    Same email -> same seed -> same fingerprint across attempts/restarts, so the
    profile's stored state matches the geometry/fingerprint it was created with.
    """
    key = (email or "").strip().lower() or "walmart-shared"
    digest = hashlib.sha256(key.encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big")


def _enter_invisible(proxy_config, pw_headless, profile_dir, seed):
    """Launch the patched-Firefox stealth engine. Returns (ctx_mgr, context).

    `context` is a BrowserContext (persistent when `profile_dir` is set, so
    cookies/localStorage age on disk across runs). Falls back to a local timezone
    when the proxy egress geo lookup fails so a flaky geo endpoint cannot kill an
    otherwise-good attempt. Mirrors signup-task.py's proven _enter_invisible.
    """
    kwargs = {
        "seed": seed,
        "headless": bool(pw_headless),
        "proxy": proxy_config,
        "locale": "en-US",
        "timezone": "",
        "extra_prefs": _firefox_steel_prefs(),
        "profile_dir": profile_dir,
    }
    ctx_mgr = InvisiblePlaywright(**kwargs)
    try:
        return ctx_mgr, ctx_mgr.__enter__()
    except Exception as first_err:
        if proxy_config is None:
            report_status(
                "browser_retry",
                "Invisible launcher geo lookup failed (%s); retrying with local timezone..." % type(first_err).__name__,
            )
            kwargs["timezone"] = _detect_local_iana_timezone()
            ctx_mgr2 = InvisiblePlaywright(**kwargs)
            try:
                return ctx_mgr2, ctx_mgr2.__enter__()
            except Exception:
                raise first_err
        raise


def _open_chrome_context(pw, profile_dir, proxy_config, tz, hide_browser, email,
                         park_offscreen, channel="chrome", disable_http2=False, slot_index=0):
    """Hardened real-Chrome persistent context â€” the fallback engine, kept from the
    previous Chromium/patchright behavior so a machine without invisible_playwright
    (or a failed stealth launch) still completes the run."""
    global _ENGINE
    _clear_stale_profile_locks(profile_dir)
    lk = dict(headless=False, args=launch_args(hide_browser, disable_http2=disable_http2,
                                                park_offscreen=park_offscreen, email=email,
                                                slot_index=slot_index),
              locale="en-US", viewport=None, timezone_id=tz)
    if channel:
        lk["channel"] = channel
    if proxy_config:
        lk["proxy"] = proxy_config
    try:
        c = pw.chromium.launch_persistent_context(str(profile_dir), **lk)
    except Exception as exc:
        report_status("browser_retry", "channel launch failed (%s); retrying bundled chromium..." % exc)
        lk.pop("channel", None)
        try:
            c = pw.chromium.launch_persistent_context(str(profile_dir), **lk)
        except Exception as exc2:
            report_status("browser_retry", "bundled chromium unavailable (%s); falling back to Playwright Firefox..." % exc2)
            ff_kw = dict(
                headless=bool(hide_browser),
                firefox_user_prefs=_firefox_steel_prefs(),
                locale="en-US",
                timezone_id=tz,
            )
            if proxy_config:
                ff_kw["proxy"] = proxy_config
            c = pw.firefox.launch_persistent_context(str(profile_dir), **ff_kw)
            try:
                c.set_default_timeout(30000)
            except Exception:
                pass
            _ENGINE = "playwright-firefox"
            return c
    try:
        c.set_default_timeout(30000)
    except Exception:
        pass
    _ENGINE = "chromium"
    return c


def run_walmart_signup(config):
    email = (config.get("email") or "").strip()
    password = (config.get("password") or "").strip() or generate_password()
    first_name = (config.get("firstName") or "").strip() or random.choice(FIRST_NAMES)
    last_name = (config.get("lastName") or "").strip() or random.choice(LAST_NAMES)
    proxy_string = config.get("proxy")
    sms_endpoint = config.get("smsEndpoint")
    otp_endpoint = config.get("otpEndpoint")
    imap_config = config.get("imap")
    attempt = max(1, int(config.get("attempt") or 1))
    max_attempts = max(1, int(config.get("maxAttempts") or 3))
    hide_browser = bool(config.get("headless", True))
    show_signal_path = config.get("showBrowserSignalPath")
    slot_index = int(config.get("slotIndex") or 0)
    task_id = config.get("taskId")
    global _ACTIVE_TASK_ID
    _ACTIVE_TASK_ID = str(task_id or "")
    warmup_enabled = config.get("warmupEnabled", True)
    max_phone_swaps = int(config.get("maxPhoneSwaps") or 1)   # default 1, was hardcoded 2
    fast_warmup = bool(config.get("fastWarmup", False))
    warmup_max_seconds = config.get("warmupMaxSeconds")
    name_retry_on_velocity = bool(config.get("nameRetryOnVelocity", False))
    retry_same_email_on_block = bool(config.get("retrySameEmailOnBlock", False))
    # Off-screen parking is on by default (current behavior). disableOffscreenPark
    # opts out (run at 60,60); parkOffscreen can also be set explicitly to override.
    if config.get("disableOffscreenPark"):
        park_offscreen = False
    elif "parkOffscreen" in config:
        park_offscreen = bool(config.get("parkOffscreen"))
    else:
        park_offscreen = True
    window_mode = "parked_offscreen" if park_offscreen else "onscreen"

    if not email:
        raise ValueError("Walmart account creation requires an email address.")
    if not sms_endpoint or not sms_endpoint.get("baseUrl") or not sms_endpoint.get("token"):
        raise ValueError("No SMS provider configured. Connect an SMS API provider in Settings -> SMS Providers.")

    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    proxy_label = proxy_config["server"] if proxy_config else "Direct (no proxy)"
    # Expose the exact endpoint the browser will launch through (host:port only, no
    # credentials) so header-vs-actual proxy mismatches are visible in the task log.
    report_status("proxy_used", "Browser will launch via %s (attempt %d/%d)" % (proxy_label, attempt, max_attempts))
    rec_dir = _get_recordings_dir(config)
    profile_dir = resolve_profile_dir(config, email, attempt=attempt)
    diag_token = sanitize_diag_token(task_id)
    logp = str(rec_dir / ("walmart-signup-%s-%s.log" % (time.strftime("%Y%m%d-%H%M%S"), diag_token)))

    def log(msg):
        log_line(logp, msg)

    log("profile_dir=%s attempt=%d" % (profile_dir, attempt))
    log("window_mode=%s hide_browser=%s" % (window_mode, hide_browser))

    geo = proxy_geo(proxy_config)
    if geo.get("status") == "auth_failed":
        # Message wording is chosen to match the queue's infrastructure-failure regex
        # (see creationTaskSort.ts INFRASTRUCTURE_FAILURE_RE) so this attempt is REFUNDED
        # and re-run on a rotated proxy instead of burning one of the email's tries.
        raise RuntimeError(
            "Proxy launch failed: HTTP 407 Proxy Authentication Required. "
            "The proxy refused the tunnel because the saved username/password were rejected; "
            "fix the proxy login or rotate to a different proxy."
        )

    # Item 11: a dead proxy is detected BEFORE a browser launch, not after. A probe
    # that cannot open a tunnel means this attempt would fail anyway, so fail fast
    # with infrastructure wording that the queue refunds (rotateProxy), rather than
    # spending a launch, a captcha wait, and one of the email's three tries on it.
    alive, reason = proxy_preflight(proxy_config)
    if not alive:
        raise RuntimeError(
            "Proxy launch failed for %s: the proxy refused to open the tunnel (%s). "
            "This exit is dead; rotate to a different proxy."
            % (proxy_label, reason)
        )

    country = (geo.get("countryCode") or "").upper()
    # US-only enforcement: refuse to run on a non-US proxy (or when geo lookup
    # fails without a confirmed US country) because velocity checks penalize
    # non-US IPs on a US-locale signup.
    if proxy_config and country != "US":
        raise RuntimeError(
            "US-only proxy required: proxy geolocates to %s (or geo lookup failed without a "
            "confirmed US country). Walmart US signup penalizes non-US IPs. Rotate to a "
            "US residential/mobile proxy before retrying." % (country or "unknown"))

    # Align the browser timezone with the US locale. Fall back to America/New_York
    # whenever geo provides no timezone or a non-US one.
    geo_tz = (geo.get("timezone") or "").strip()
    tz = geo_tz if (geo_tz.startswith("America/") or geo_tz == "Pacific/Honolulu") else "America/New_York"
    locale = "en-US"
    log("final_context locale=%s timezone_id=%s countryCode=%s" % (locale, tz, country or "unknown"))
    report_status("starting", "Starting Walmart signup for %s | Proxy: %s | SMS: %s | Hidden: %s | tz: %s | Attempt %d/%d"
                  % (email, proxy_label, sms_endpoint.get("providerName") or "SMS", hide_browser, tz, attempt, max_attempts))
    log("geo=%s profile=%s" % (json.dumps(geo), profile_dir))

    # Firefox is launched HEADED and parked off-screen at (-16000) by the win32
    # controller (real rendering, instant reveal). With invisible_playwright
    # absent (or on darwin) the Chromium fallback keeps its --window-position
    # parking and the signal-only controller. When parking is opted out the
    # window simply stays visible, so no controller is needed.
    use_win_park = (sys.platform == "win32" and HAS_INVISIBLE
                    and hide_browser and park_offscreen)
    if use_win_park:
        window_ctrl = BrowserWindowController(
            hide_initially=True, show_signal_path=show_signal_path, slot_index=slot_index
        )
        window_ctrl.start()
    elif sys.platform == "win32":
        window_ctrl = WindowController(hidden=hide_browser, show_signal_path=show_signal_path,
                                       park_offscreen=park_offscreen, slot_index=slot_index)
        if hide_browser:
            window_ctrl.start()
    else:
        window_ctrl = WindowController(hidden=hide_browser, show_signal_path=show_signal_path,
                                       park_offscreen=park_offscreen, slot_index=slot_index)
        if sys.platform == "darwin":
            window_ctrl.start()

    try:
        global _ENGINE
        _ENGINE = "invisible-firefox" if HAS_INVISIBLE else "chromium"
        report_status("engine", "Using %s" % _ENGINE)

        def _run_once(disable_http2=False, skip_warmup=False, initial_signin_url=""):
            if HAS_INVISIBLE:
                # When win32 parking is active, Firefox must launch HEADED so the
                # controller can park it at (-16000) and reveal it instantly.
                # Otherwise invisible_playwright's own headless virtual desktop
                # is used (real rendering; reveal is a no-op there).
                pw_headless = False if use_win_park else hide_browser
                ctx_mgr, ctx = _enter_invisible(proxy_config, pw_headless, profile_dir, seed=_seed_for(email))
                try:
                    page = ctx.pages[0] if ctx.pages else ctx.new_page()
                    _run_flow(page, email, password, first_name, last_name, sms_endpoint, warmup_enabled, log,
                              otp_endpoint=otp_endpoint, imap_config=imap_config, window_ctrl=window_ctrl,
                              max_phone_swaps=max_phone_swaps, skip_warmup=skip_warmup,
                              initial_signin_url=initial_signin_url, fast_warmup=fast_warmup,
                              warmup_max_seconds=warmup_max_seconds,
                              name_retry_on_velocity=name_retry_on_velocity,
                              retry_same_email_on_block=retry_same_email_on_block,
                              geo_info=geo)
                finally:
                    try:
                        ctx_mgr.__exit__(None, None, None)
                    except Exception:
                        pass
            else:
                if sync_playwright is None:
                    raise RuntimeError("No browser engine available (invisible_playwright and playwright/patchright both missing).")
                with sync_playwright() as pw:
                    ctx = _open_chrome_context(pw, profile_dir, proxy_config, tz, hide_browser, email,
                                               park_offscreen, disable_http2=disable_http2,
                                               slot_index=slot_index)
                    try:
                        page = ctx.pages[0] if ctx.pages else ctx.new_page()
                        _run_flow(page, email, password, first_name, last_name, sms_endpoint, warmup_enabled, log,
                                  otp_endpoint=otp_endpoint, imap_config=imap_config, window_ctrl=window_ctrl,
                                  max_phone_swaps=max_phone_swaps, skip_warmup=skip_warmup,
                                  initial_signin_url=initial_signin_url, fast_warmup=fast_warmup,
                                  warmup_max_seconds=warmup_max_seconds,
                                  name_retry_on_velocity=name_retry_on_velocity,
                                  retry_same_email_on_block=retry_same_email_on_block,
                                  geo_info=geo)
                    finally:
                        try:
                            ctx.close()
                        except Exception:
                            pass

        try:
            _run_once(disable_http2=False)
        except _Http2ProtocolError as h2_exc:
            retry_http1_url = h2_exc.saved_href or ""
            log("ERR_HTTP2_PROTOCOL_ERROR encountered; relaunching over HTTP/1.1 (url=%s)" % retry_http1_url)
            report_status("browser_retry",
                          "Proxy hit ERR_HTTP2_PROTOCOL_ERROR on identity.walmart.com; reopening over HTTP/1.1...")
            _sleep(1.0, 2.0)
            _run_once(disable_http2=True, skip_warmup=True, initial_signin_url=retry_http1_url)
    finally:
        # Never leave the browser on the desktop after the run (unless the user
        # opted out of parking, in which case it is meant to stay visible).
        if hide_browser:
            try:
                window_ctrl.hide()
            except Exception:
                pass
        window_ctrl.stop()
    return True


def warm_shared_profile(config, minutes=10):
    """Pre-warm the shared Chrome profile by browsing benign sites and, every
    5th iteration, walmart.com -- WITHOUT creating an account. Ages the profile
    across runs so it stops looking like a fresh install; cookies/localStorage
    persist to disk when the context closes cleanly."""
    minutes = max(1, int(minutes or 10))
    proxy_string = config.get("proxy")
    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    profile_dir = resolve_profile_dir(config, "")
    tz = "America/New_York"
    try:
        geo = proxy_geo(proxy_config)
        tz = geo.get("timezone") or tz
    except Exception:
        pass

    sites = [
        "https://www.google.com",
        "https://www.youtube.com",
        "https://weather.com",
        "https://www.bing.com",
        "https://www.amazon.com",
        "https://www.target.com",
        "https://www.bestbuy.com",
        "https://www.cnn.com",
    ]

    deadline = time.monotonic() + minutes * 60
    iteration = 0
    report_status("profile_warm", "Warming shared profile %s for %d min..." % (profile_dir, minutes))

    global _ENGINE
    _ENGINE = "invisible-firefox" if HAS_INVISIBLE else "chromium"
    report_status("engine", "Using %s" % _ENGINE)

    def _warm_with_invisible():
        ctx_mgr, ctx = _enter_invisible(proxy_config, True, profile_dir, seed=_seed_for(""))
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            return _warm_loop(page, deadline)
        finally:
            try:
                ctx_mgr.__exit__(None, None, None)
            except Exception:
                pass

    def _warm_with_chrome():
        if sync_playwright is None:
            raise RuntimeError("No browser engine available for warmup.")
        with sync_playwright() as pw:
            ctx = _open_chrome_context(pw, profile_dir, proxy_config, tz, True, "", park_offscreen=True)
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                return _warm_loop(page, deadline)
            finally:
                try:
                    ctx.close()
                except Exception:
                    pass

    if HAS_INVISIBLE:
        iteration = _warm_with_invisible()
    else:
        iteration = _warm_with_chrome()
    report_status("profile_warm", "Shared profile warm complete (%d iterations)." % iteration)


def _warm_loop(page, deadline):
    """Browse benign sites and, every 5th iteration, walmart.com -- WITHOUT creating
    an account. Ages the profile across runs so it stops looking like a fresh install.
    Returns the number of browsing iterations performed."""
    count = 0
    sites = [
        "https://www.google.com",
        "https://www.youtube.com",
        "https://weather.com",
        "https://www.bing.com",
        "https://www.amazon.com",
        "https://www.target.com",
        "https://www.bestbuy.com",
        "https://www.cnn.com",
    ]
    while time.monotonic() < deadline:
        count += 1
        if count % 5 == 0:
            report_status("profile_warm", "iteration %d: browsing walmart.com..." % count)
            try:
                page.goto("https://www.walmart.com", wait_until="domcontentloaded", timeout=45000)
            except Exception as exc:
                report_status("profile_warm", "walmart goto error: %s" % exc)
            _dismiss_walmart_overlays(page)
            stop = min(deadline, time.monotonic() + random.uniform(30, 90))
            while time.monotonic() < stop:
                human_scroll(page, random.randint(1, 3))
                _sleep(2.0, 5.0)
                if random.random() < 0.25:
                    cat = _first_visible(page, ['a[href*="/cp/"]', 'a[href*="/browse/"]', 'a[href*="/ip/"]'])
                    if cat is not None:
                        try:
                            human_move_and_click(page, cat)
                            _sleep(3.0, 6.0)
                            _dismiss_walmart_overlays(page)
                        except Exception:
                            pass
            continue

        site = random.choice(sites)
        report_status("profile_warm", "iteration %d: browsing %s..." % (count, site))
        try:
            page.goto(site, wait_until="domcontentloaded", timeout=45000)
        except Exception as exc:
            report_status("profile_warm", "goto error for %s: %s" % (site, exc))
        stop = min(deadline, time.monotonic() + random.uniform(20, 60))
        while time.monotonic() < stop:
            human_scroll(page, random.randint(1, 3))
            _sleep(2.0, 5.0)
        _dismiss_walmart_overlays(page)
    return count


def main():
    parser = argparse.ArgumentParser(description="Walmart signup task worker")
    parser.add_argument("--config", help="Path to JSON task configuration file")
    parser.add_argument("--warmup-profile", action="store_true",
                        help="Pre-warm the shared browser profile without "
                             "running signup.")
    parser.add_argument("--warmup-minutes", type=int, default=10)
    args = parser.parse_args()
    config = {}
    if args.config and Path(args.config).exists():
        try:
            config = json.loads(Path(args.config).read_text(encoding="utf-8"))
        except Exception as exc:
            report_status("error", "Could not read config file: %s" % exc)
            sys.exit(1)
    elif not sys.stdin.isatty():
        try:
            raw_stdin = sys.stdin.read().strip()
            if raw_stdin:
                config = json.loads(raw_stdin)
        except Exception as exc:
            report_status("error", "Could not read stdin config: %s" % exc)
            sys.exit(1)
    if not config:
        report_status("error", "No task configuration provided.")
        sys.exit(1)
    if args.warmup_profile:
        warm_shared_profile(config, minutes=args.warmup_minutes)
        sys.exit(0)
    try:
        run_walmart_signup(config)
    except Exception as exc:
        print("RESULT: " + json.dumps({"ok": False, "code": classify_failure(exc),
                                       "message": "%s: %s" % (type(exc).__name__, exc)}), flush=True)
        report_status("failed", "%s: %s" % (type(exc).__name__, exc))
        sys.exit(1)


if __name__ == "__main__":
    main()
