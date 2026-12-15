#!/usr/bin/env python3
"""Observe an Outlook signup from start to finish, with the verdict captured.

Why this exists
---------------
`signup-task.py` reports *that* account creation was blocked, never *why*. Microsoft's
signup gate is scored in-page by a third-party sensor (HUMAN Security / PerimeterX,
whose cookies land on `.hsprotect.net`) plus Microsoft's own device collector
(`df.cfp.microsoft.com`). Neither writes its verdict into the page: it arrives as a
response on `signup.live.com/API/*` and as the `_px3` / `_pxde` cookies.

This harness runs the same launch path, the same machine identity and the same entry
navigation as the worker (`_enter_invisible`, `resolve_profile_identity`,
`open_signup_page`), but attaches passive instrumentation:

  * every request/response on signup.live.com, login.live.com,
    login.microsoftonline.com, hsprotect.net and df.cfp.microsoft.com - status and the
    (redacted) JSON body of `*/API/*` calls;
  * the browser fingerprint a bot-wall reads, at each stage of the flow;
  * the PerimeterX cookies, including the base64 payload inside `_pxde`;
  * console errors / request failures / dialogs.

Two modes:
  --probe   loads landing -> signup, dwells there and dumps the signal. Never types an
            address, never submits. Zero side effects; safe to run any time.
  --full    runs the real worker flow (run_signup_task) with the same instrumentation
            attached, so a failure comes back with the verdict body the queue log loses.

Usage (repo root):
  python desktop/observe-signup.py --probe
  python desktop/observe-signup.py --probe --proxy 1.2.3.4:3120:user:pass
  python desktop/observe-signup.py --full --handle first.last12345 --password 'Xx!...' \
      --backup-email me@example.com --proxy 1.2.3.4:3120:user:pass
  python desktop/observe-signup.py --full --auto-identity        # mints its own identity

Every run writes %TEMP%/habibi-diag/observe-<stamp>.json and prints a summary.
"""

import argparse
import base64
import importlib.util
import json
import os
import random
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

HERE = Path(__file__).resolve().parent
WORKER_PATH = HERE / "signup-task.py"

# Hosts whose traffic explains the verdict. Everything else is counted only.
WATCH_HOSTS = (
    "signup.live.com",
    "login.live.com",
    "login.microsoftonline.com",
    "account.live.com",
    "outlook.live.com",
    "hsprotect.net",
    "cfp.microsoft.com",
    "microsoft.com",
)

# Endpoints whose response body carries the decision.
BODY_HOSTS = (
    "signup.live.com",
    "login.live.com",
    # The MSA risk gate: POST .../api/v1.0/risk/initialize at page load and
    # POST .../api/v1.0/risk/verify at submit. verify answering 403 IS the block.
    "login.microsoftonline.com",
    "hsprotect.net",
    "cfp.microsoft.com",
)

PX_COOKIES = ("_px3", "_pxde", "_pxvid")

FINGERPRINT_JS = r"""
() => {
  const g = (fn) => { try { return fn(); } catch (e) { return "ERR:" + e.message; } };
  const gl = g(() => {
    const c = document.createElement("canvas");
    const ctx = c.getContext("webgl") || c.getContext("experimental-webgl");
    if (!ctx) return null;
    const dbg = ctx.getExtension("WEBGL_debug_renderer_info");
    return {
      vendor: ctx.getParameter(ctx.VENDOR),
      renderer: ctx.getParameter(ctx.RENDERER),
      unmaskedVendor: dbg ? ctx.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
      unmaskedRenderer: dbg ? ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null
    };
  });
  return {
    href: location.href,
    title: document.title,
    referrer: document.referrer,
    historyLength: history.length,
    nav: g(() => ({
      ua: navigator.userAgent,
      appVersion: navigator.appVersion,
      platform: navigator.platform,
      vendor: navigator.vendor,
      productSub: navigator.productSub,
      buildID: navigator.buildID,
      oscpu: navigator.oscpu,
      webdriver: navigator.webdriver,
      languages: navigator.languages,
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory,
      maxTouchPoints: navigator.maxTouchPoints,
      doNotTrack: navigator.doNotTrack,
      cookieEnabled: navigator.cookieEnabled,
      pdfViewerEnabled: navigator.pdfViewerEnabled,
      plugins: Array.from(navigator.plugins || []).map(p => p.name),
      mimeTypeCount: navigator.mimeTypes ? navigator.mimeTypes.length : null
    })),
    screen: g(() => ({
      width: screen.width, height: screen.height,
      availWidth: screen.availWidth, availHeight: screen.availHeight,
      colorDepth: screen.colorDepth,
      orientation: screen.orientation ? screen.orientation.type : null
    })),
    window: g(() => ({
      outerWidth: outerWidth, outerHeight: outerHeight,
      innerWidth: innerWidth, innerHeight: innerHeight,
      screenX: screenX, screenY: screenY,
      devicePixelRatio: devicePixelRatio,
      mozPaintCount: window.mozPaintCount,
      mozInnerScreenX: window.mozInnerScreenX,
      mozInnerScreenY: window.mozInnerScreenY
    })),
    doc: g(() => ({
      visibilityState: document.visibilityState,
      hidden: document.hidden,
      hasFocus: document.hasFocus(),
      readyState: document.readyState,
      bodyChildren: document.body ? document.body.children.length : null
    })),
    time: g(() => ({
      now: Math.round(performance.now()),
      local: new Date().toString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      offsetMinutes: new Date().getTimezoneOffset()
    })),
    misc: g(() => ({
      notificationPermission: typeof Notification === "undefined" ? null : Notification.permission,
      chrome: typeof window.chrome
    })),
    audit: g(() => {
      // A PerimeterX-class sensor fingerprints *how* a property answers, not only what it
      // says: a spoofed getter stops being "function ... { [native code] }". Anything but
      // "native" here is a detection surface independent of the value being right.
      const nat = (obj, prop) => {
        try {
          const d = Object.getOwnPropertyDescriptor(obj, prop);
          if (!d) return "absent";
          const fn = d.get || d.value;
          if (typeof fn !== "function") return "value:" + typeof d.value;
          const src = Function.prototype.toString.call(fn);
          if (/\[native code\]/.test(src)) return "native";
          return "PATCHED" + (fn.name ? "(" + fn.name + ")" : "");
        } catch (e) { return "ERR:" + e.message; }
      };
      const out = {};
      [
        [Navigator.prototype, "webdriver"], [Navigator.prototype, "userAgent"],
        [Navigator.prototype, "platform"], [Navigator.prototype, "oscpu"],
        [Navigator.prototype, "hardwareConcurrency"], [Navigator.prototype, "plugins"],
        [Navigator.prototype, "mimeTypes"], [Navigator.prototype, "languages"],
        [Navigator.prototype, "deviceMemory"], [Navigator.prototype, "maxTouchPoints"],
        [Screen.prototype, "width"], [Screen.prototype, "height"],
        [Screen.prototype, "availWidth"], [Screen.prototype, "availHeight"],
        [Screen.prototype, "colorDepth"],
        [WebGLRenderingContext.prototype, "getParameter"],
        [CanvasRenderingContext2D.prototype, "getImageData"],
        [HTMLCanvasElement.prototype, "toDataURL"],
        [Element.prototype, "getBoundingClientRect"],
        [AudioBuffer.prototype, "getChannelData"],
        [Date.prototype, "getTimezoneOffset"],
        [Window.prototype, "outerWidth"],
      ].forEach(([proto, prop]) => { out[prop] = nat(proto, prop); });
      out.pluginsIsPluginArray = (typeof PluginArray !== "undefined") && (navigator.plugins instanceof PluginArray);
      out.mimeTypesIsMimeTypeArray = (typeof MimeTypeArray !== "undefined") && (navigator.mimeTypes instanceof MimeTypeArray);
      out.pluginsTag = Object.prototype.toString.call(navigator.plugins);
      out.ownPropsOnNavigator = Object.getOwnPropertyNames(navigator).length;
      out.shadowed = {
        devicePixelRatio: nat(Window.prototype, "devicePixelRatio"),
        screenX: nat(Window.prototype, "screenX"),
        innerWidth: nat(Window.prototype, "innerWidth"),
        mozInnerScreenX: typeof window.mozInnerScreenX
      };
      out.uaSaysMac = /Macintosh|Mac OS X/.test(navigator.userAgent);
      out.platformSaysWin = /Win/.test(String(navigator.platform));
      return out;
    }),
    webgl: gl
  };
}
"""


def _load_worker():
    """Import signup-task.py (its name is not a legal module identifier)."""
    if not WORKER_PATH.exists():
        raise SystemExit(f"Cannot find the worker at {WORKER_PATH}")
    spec = importlib.util.spec_from_file_location("signup_task_worker", WORKER_PATH)
    module = importlib.util.module_from_spec(spec)
    sys.modules["signup_task_worker"] = module
    spec.loader.exec_module(module)
    return module


def _redact_url(raw_url):
    try:
        parts = urlsplit(raw_url)
    except Exception:
        return "<unparseable>"
    if parts.scheme in {"data", "blob"}:
        return f"{parts.scheme}:<redacted>"
    query = urlencode([(k, "<redacted>") for k, _ in parse_qsl(parts.query, keep_blank_values=True)])
    return urlunsplit((parts.scheme, parts.netloc, parts.path, query, ""))


def _redact_body(text, limit=3000):
    """Keep the shape of a JSON answer, drop every long opaque token."""
    if not text:
        return ""
    text = text[:limit]
    for marker in ("eyJ", "P1_", "AAAA"):
        while marker in text:
            start = text.index(marker)
            end = start
            while end < len(text) and text[end] not in '",}':
                end += 1
            if end - start < 40:
                break
            text = text[:start] + f"<blob {end - start}b>" + text[end:]
    return text


def _decode_pxde(value):
    """`_pxde` is `<hex>:<base64 json>`; the JSON is readable and names the incident."""
    if not value or ":" not in value:
        return None
    _, _, b64 = value.partition(":")
    b64 += "=" * (-len(b64) % 4)
    try:
        return json.loads(base64.urlsafe_b64decode(b64).decode("utf-8", "replace"))
    except Exception:
        return None


def _host_matches(host, watched):
    return any(host == w or host.endswith("." + w) for w in watched)


class Observation:
    """Collects everything a run reveals and writes it to one JSON report."""

    def __init__(self, label):
        self.label = label
        self.stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        self.started = time.time()
        self.stages = []      # [{stage, at, url, fingerprint, cookies}]
        self.requests = []    # [{at, method, host, path, status, body}]
        self.console = []
        self.failures = []
        self.dialogs = []
        self.pages = []
        self.notes = []

    def note(self, message):
        self.notes.append({"at": round(time.time() - self.started, 2), "note": message})
        print(f"[observe] {message}", flush=True)

    def report_path(self):
        diag = Path(os.environ.get("TEMP") or os.environ.get("TMP") or "/tmp") / "habibi-diag"
        diag.mkdir(parents=True, exist_ok=True)
        return diag / f"observe-{self.stamp}.json"

    def save(self, extra=None):
        payload = {
            "label": self.label,
            "startedAt": datetime.fromtimestamp(self.started).isoformat(timespec="seconds"),
            "durationSec": round(time.time() - self.started, 1),
            "python": sys.version.split()[0],
            "platform": sys.platform,
            "notes": self.notes,
            "stages": self.stages,
            "requests": self.requests,
            "console": self.console,
            "failures": self.failures,
            "dialogs": self.dialogs,
            "pages": self.pages,
            "extra": extra or {},
        }
        path = self.report_path()
        path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        return path

    def attach_context(self, context):
        try:
            context.on("page", lambda page: self.attach_page(page))
        except Exception as exc:
            self.note(f"could not listen for pages: {exc}")
        try:
            for page in list(getattr(context, "pages", ()) or ()):
                self.attach_page(page)
        except Exception:
            pass
        try:
            context.on("requestfailed", self._on_requestfailed)
        except Exception:
            pass
        return context

    def attach_page(self, page):
        try:
            self.pages.append({"at": round(time.time() - self.started, 2), "url": _redact_url(page.url or "")})
        except Exception:
            pass
        for event, handler in (
            ("response", self._on_response),
            ("requestfailed", self._on_requestfailed),
            ("console", self._on_console),
            ("dialog", self._on_dialog),
        ):
            try:
                page.on(event, handler)
            except Exception:
                pass

    def _on_response(self, response):
        try:
            request = response.request
            parts = urlsplit(response.url or "")
            host = parts.netloc.lower()
            if not _host_matches(host, WATCH_HOSTS):
                return
            entry = {
                "at": round(time.time() - self.started, 2),
                "method": request.method,
                "host": host,
                "path": parts.path,
                "status": response.status,
                "type": response.headers.get("content-type", "")[:60],
            }
            if _host_matches(host, BODY_HOSTS) and request.method in ("GET", "POST"):
                try:
                    entry["body"] = _redact_body(response.text())
                except Exception:
                    pass
                try:
                    entry["resHeaders"] = {
                        k.lower(): v for k, v in response.headers.items()
                        if k.lower() in ("x-ms-error-code", "www-authenticate", "content-type", "server")
                    }
                except Exception:
                    pass
            if request.method == "POST" and request.post_data:
                try:
                    entry["postKeys"] = sorted(json.loads(request.post_data).keys())
                    if _host_matches(host, BODY_HOSTS):
                        entry["post"] = _redact_body(request.post_data, limit=1200)
                except Exception:
                    entry["postLen"] = len(request.post_data)
                    if _host_matches(host, BODY_HOSTS):
                        entry["post"] = _redact_body(request.post_data, limit=1200)
            self.requests.append(entry)
            if "/API/" in parts.path or "/risk/" in parts.path:
                print(
                    f"[net] {request.method} {host}{parts.path} -> {response.status} "
                    f"{entry.get('body', '')[:200]}",
                    flush=True,
                )
        except Exception:
            pass

    def _on_requestfailed(self, request):
        try:
            host = urlsplit(request.url).netloc.lower()
            if not _host_matches(host, WATCH_HOSTS):
                return
            self.failures.append(
                {
                    "at": round(time.time() - self.started, 2),
                    "url": _redact_url(request.url),
                    "error": str(request.failure or "failed"),
                }
            )
        except Exception:
            pass

    def _on_console(self, message):
        try:
            if message.type in ("error", "warning"):
                self.console.append(
                    {"at": round(time.time() - self.started, 2), "type": message.type, "text": message.text[:300]}
                )
        except Exception:
            pass

    def _on_dialog(self, dialog):
        try:
            self.dialogs.append(
                {"at": round(time.time() - self.started, 2), "type": dialog.type, "text": dialog.message[:200]}
            )
            dialog.dismiss()
        except Exception:
            pass


def _px_cookies(context):
    """PerimeterX cookies (the risk engine's own state) for this profile."""
    found = {}
    try:
        for cookie in context.cookies():
            name = cookie.get("name")
            if name in PX_COOKIES and "hsprotect" in (cookie.get("domain") or ""):
                found[name] = cookie.get("value")
    except Exception:
        return found
    if found.get("_pxde"):
        found["_pxdeDecoded"] = _decode_pxde(found["_pxde"])
    for name in list(found):
        value = found[name]
        if name.startswith("_px") and isinstance(value, str) and len(value) > 60:
            found[name] = value[:60] + f"...<{len(value)}b>"
    return found


def _cookie_summary(context):
    """Which Microsoft device IDs this session minted (MUID/ClientId/ai_user...)."""
    wanted = {
        "MUID",
        "ClientId",
        "ai_user",
        "MicrosoftApplicationsTelemetryDeviceId",
        "MSFPC",
        "uaid",
        "NAP",
        "ANON",
        "HSP",
    }
    out = {}
    try:
        for cookie in context.cookies():
            if cookie.get("name") in wanted:
                out[f"{cookie.get('domain')}|{cookie.get('name')}"] = str(cookie.get("value"))[:40]
    except Exception:
        pass
    return out


def _stage(observation, page, context, stage):
    """Snapshot fingerprint + cookies + current URL for one step of the flow."""
    try:
        fingerprint = page.evaluate(FINGERPRINT_JS) or {}
    except Exception as exc:
        fingerprint = {"error": f"{type(exc).__name__}: {exc}"}
    entry = {
        "stage": stage,
        "at": round(time.time() - observation.started, 2),
        "url": _redact_url(page.url or ""),
        "urlParams": _url_params(page.url or ""),
        "fingerprint": fingerprint,
        "cookies": _px_cookies(context),
    }
    observation.stages.append(entry)
    px = entry["cookies"]
    print(
        f"[stage] {stage}: url={entry['url']} px3={'yes' if px.get('_px3') else 'no'} "
        f"pxde={json.dumps(px.get('_pxdeDecoded')) if px.get('_pxdeDecoded') else '-'}",
        flush=True,
    )
    return entry


def _build_config(args, email):
    config = {
        "headless": bool(getattr(args, "headless", False)),
        "profileMode": args.profile_mode,
        "attempt": 1,
        "email": email,
        "handle": (email.split("@")[0] if email else ""),
    }
    if args.proxy:
        config["proxy"] = args.proxy
    if args.profile_dir:
        config["profileDir"] = args.profile_dir
    if args.runtime_dir:
        config["runtimeDir"] = args.runtime_dir
    return config


def _launch(worker, config, observation):
    """Same launch path as the worker: persistent profile + stable machine seed."""
    proxy_config = worker.parse_proxy(config.get("proxy")) if config.get("proxy") else None
    profile_dir, seed = worker.resolve_profile_identity(config, config["email"], 1)
    worker.report_status(
        "profile",
        f"profile {Path(profile_dir).name} | seed {seed if seed is not None else 'from profile record'} "
        f"| proxy {proxy_config['server'] if proxy_config else 'Direct (no proxy)'}",
    )
    # Headful unless --hide: a real window is what a person would have, and the engine
    # only paints/animates like one when it is not headless.
    headless = bool(config.get("headless"))
    ctx_mgr, context = worker._enter_invisible(
        proxy_config,
        headless,
        profile_dir=profile_dir,
        seed=seed,
    )
    observation.attach_context(context)
    return ctx_mgr, context, proxy_config, profile_dir


def _wait_for_signup_without_renav(worker, page, timeout=45):
    """Click the entry link and wait, WITHOUT the en-US re-navigation the worker does.

    Measures the cost of that extra page load: it is a second boot of the signup page
    inside the risk engine's session, which is exactly what an automation detector counts.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for candidate in reversed(page.context.pages):
            if not candidate.is_closed() and worker.SIGNUP_DESTINATION_RE.search(candidate.url or ""):
                return candidate
        page.wait_for_timeout(250)
    raise RuntimeError("Signup page did not appear without re-navigation.")


def _url_params(url):
    """The non-secret query values that decide whether a locale reload happens."""
    keep = ("mkt", "lc", "uiflavor", "fluent", "cobrandid", "client_id", "lic", "fl", "suc")
    try:
        parts = urlsplit(url)
    except Exception:
        return {}
    out = {}
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        if key.lower() in keep:
            out[key.lower()] = value[:80]
    return out


def run_probe(args):
    """Load landing -> signup, dwell, dump the fingerprint/cookie/network signal."""
    worker = _load_worker()
    observation = Observation("probe")
    stamp = datetime.now().strftime("%H%M%S")
    email = f"probe.{stamp}@outlook.com"
    config = _build_config(args, email)
    print(f"[observe] probe {stamp}: proxy={config.get('proxy') or 'Direct (no proxy)'}", flush=True)

    ctx_mgr = None
    window_ctrl = None
    try:
        # Production parks the window off-screen while the flow runs; the probe does the
        # same unless asked for a literal headless launch, because the parked window is
        # exactly what the page's geometry APIs end up describing.
        if not getattr(args, "headless", False):
            try:
                window_ctrl = worker.BrowserWindowController(hide_initially=True, slot_index=0)
                window_ctrl.start()
            except Exception as exc:
                observation.note(f"window parking unavailable: {type(exc).__name__}: {exc}")
                window_ctrl = None
        ctx_mgr, context, proxy_config, profile_dir = _launch(worker, config, observation)
        exit_ip = worker.check_exit_ip(context)
        exit_route = "browser request channel"
        if not exit_ip and proxy_config:
            exit_ip = worker.check_proxy_endpoint(proxy_config)
            exit_route = "proxied HTTP probe"
        observation.note(f"exit IP ({exit_route}): {exit_ip or 'unavailable'}")
        page = context.new_page()
        observation.attach_page(page)

        worker.report_status("landing", "Probe step 1/5: opening the Outlook landing page...")
        page.goto(
            "https://www.microsoft.com/en-us/microsoft-365/outlook/log-in",
            wait_until="domcontentloaded",
            timeout=45000,
        )
        page.wait_for_timeout(int(args.dwell * 1000))
        _stage(observation, page, context, "landing")

        worker.report_status("signup_page", "Probe step 2/5: clicking 'Create free account'...")
        entry_link = worker.find_entry_link(page)
        if args.raw_entry:
            worker.human_move_and_click(page, entry_link)
            signup_page = _wait_for_signup_without_renav(worker, page)
            observation.note("raw entry: signup page opened without the en-US re-navigation")
        else:
            signup_page = worker.open_signup_page(page, entry_link)

        observation.attach_page(signup_page)
        worker.report_status("signup_loaded", f"Probe step 3/5: signup page loaded: {_redact_url(signup_page.url)}")
        _stage(observation, signup_page, context, "signup_loaded")

        # The sensor needs quiet dwell before its first payload; sample it twice so a
        # late-minted _px3 / a late block is visible rather than guessed at.
        worker.report_status("dwell", "Probe step 4/5: dwelling on the signup form (nothing typed)...")
        signup_page.wait_for_timeout(int(args.dwell * 1000))
        _stage(observation, signup_page, context, "signup_dwell_1")
        try:
            worker.human_scroll(signup_page)
        except Exception:
            pass
        signup_page.wait_for_timeout(int(args.dwell * 1000))
        entry = _stage(observation, signup_page, context, "signup_dwell_2")

        blocked = False
        try:
            blocked = signup_page.get_by_text(worker.SIGNUP_BLOCK_TEXT).filter(visible=True).count() > 0
        except Exception:
            pass
        observation.note(f"block page visible: {blocked}")

        extra = {
            "mode": "probe",
            "profileDir": str(profile_dir),
            "proxy": proxy_config,
            "deviceIds": _cookie_summary(context),
            "blockVisible": blocked,
            "finalUrl": entry["url"],
            "urlParams": {
                stage["stage"]: stage.get("urlParams", {}) for stage in observation.stages
            },
            "parked": window_ctrl is not None,
            "exitIp": exit_ip,
        }
        print(f"[observe] signup url params: {json.dumps(extra['urlParams'].get('signup_loaded', {}))}", flush=True)
        path = observation.save(extra)
        print(f"[observe] report written: {path}", flush=True)
        _print_summary(observation, extra)
        return 0
    finally:
        if ctx_mgr is not None:
            try:
                ctx_mgr.__exit__(None, None, None)
            except Exception:
                pass
        if window_ctrl is not None:
            try:
                window_ctrl.stop()
            except Exception:
                pass


def run_vanilla(args):
    """Control: measure the SAME fingerprint in an unpatched Firefox on this machine.

    Without this, every deviation in the engine's output looks like a tell. With it, we
    can tell which values a real Firefox on this PC reports and which are engine artifacts.
    """
    from playwright.sync_api import sync_playwright

    worker = _load_worker()
    observation = Observation("vanilla")
    with sync_playwright() as p:
        browser = p.firefox.launch(headless=False)
        context = browser.new_context(locale="en-US")
        observation.attach_context(context)
        page = context.new_page()
        observation.attach_page(page)
        page.goto(
            "https://www.microsoft.com/en-us/microsoft-365/outlook/log-in",
            wait_until="domcontentloaded",
            timeout=45000,
        )
        page.wait_for_timeout(int(args.dwell * 1000))
        _stage(observation, page, context, "landing")
        # Stack a plain signup navigation too: the form is where the sensor scores.
        page.goto("https://signup.live.com/signup?lic=1", wait_until="domcontentloaded", timeout=45000)
        page.wait_for_timeout(int(args.dwell * 1000))
        _stage(observation, page, context, "signup_loaded")
        extra = {"mode": "vanilla", "browser": browser.version, "deviceIds": _cookie_summary(context)}
        try:
            browser.close()
        except Exception:
            pass
    path = observation.save(extra)
    print(f"[observe] report written: {path}", flush=True)
    _print_summary(observation, extra)
    return 0


IDENTITY_FIRST_NAMES = (
    "Amanda", "Bradley", "Cynthia", "Derek", "Elena", "Frank", "Gloria", "Hector",
    "Irene", "Jason", "Karen", "Leonard", "Monica", "Nathan", "Olivia", "Patrick",
    "Rachel", "Steven", "Teresa", "Victor", "Wendy", "Douglas", "Priya", "Marcus",
)

IDENTITY_LAST_NAMES = (
    "Bennett", "Caldwell", "Delgado", "Ellison", "Fletcher", "Garrison", "Holloway",
    "Ingram", "Jefferson", "Kessler", "Lambert", "Mercer", "Norwood", "Osborne",
    "Pruitt", "Quinlan", "Ramsey", "Sutton", "Thornton", "Vaughn", "Whitaker",
)


def mint_identity():
    """Mint a plausible adult identity, the same shape the app hands the worker.

    A full run needs a name, a handle, a birth date and a password that Microsoft has never
    seen. Minting them here keeps the decisive test a single command, and keeps the values
    consistent with each other (the handle is the name, the birth date is an adult's).
    """
    first = random.choice(IDENTITY_FIRST_NAMES)
    last = random.choice(IDENTITY_LAST_NAMES)
    alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    password = (
        "".join(random.choice(alphabet) for _ in range(9))
        + random.choice("!@#$%&*")
        + str(random.randint(10, 99))
    )
    return {
        "firstName": first,
        "lastName": last,
        "handle": f"{first.lower()}.{last.lower()}{random.randint(100000, 999999)}",
        "password": password,
        "birthdate": {
            "month": random.randint(1, 12),
            "day": random.randint(1, 28),
            "year": random.randint(1982, 2003),
        },
    }


def _parse_birthdate(text):
    """MM/DD/YYYY -> the worker's birthdate dict (falls back to June 15 1995)."""
    try:
        month, day, year = (int(part) for part in str(text).replace("-", "/").split("/"))
    except Exception:
        return {"month": 6, "day": 15, "year": 1995}
    if not (1 <= month <= 12 and 1 <= day <= 31 and 1900 <= year <= 2020):
        return {"month": 6, "day": 15, "year": 1995}
    return {"month": month, "day": day, "year": year}


def run_full(args):
    """Run the real worker flow with instrumentation attached to the same context."""
    worker = _load_worker()
    observation = Observation("full")
    identity = mint_identity() if getattr(args, "auto_identity", False) else None
    if identity:
        args.handle = identity["handle"]
        args.password = identity["password"]
        args.first_name = identity["firstName"]
        args.last_name = identity["lastName"]
    handle = args.handle.strip()
    email = handle if "@" in handle else f"{handle}@outlook.com"
    birthdate = identity["birthdate"] if identity else _parse_birthdate(args.birthdate)
    config = _build_config(args, email)
    config.update(
        {
            "firstName": args.first_name,
            "lastName": args.last_name,
            "handle": handle.split("@")[0],
            "password": args.password,
            "backupEmail": args.backup_email,
            "birthdate": birthdate,
            "taskId": f"observe-{observation.stamp}",
            "slotIndex": 0,
            "showBrowserSignalPath": None,
        }
    )
    if (getattr(args, "pause_at", None) or "").strip():
        # The inspector is a Firefox window too: a parked window parks it. Recording needs it on
        # screen, so this run keeps the browser visible. It does not go headless - the inspector
        # has no place in a headless browser.
        config["headless"] = False
    if identity:
        # The identity only exists on this machine; keep it next to the report so a
        # successful creation can still be claimed after the run.
        diag = observation.report_path().parent
        identity_path = diag / f"identity-{observation.stamp}.json"
        identity_path.write_text(json.dumps(identity, indent=2), encoding="utf-8")
        observation.note(
            f"minted identity: {args.first_name} {args.last_name} / {email} / "
            f"{birthdate['month']}/{birthdate['day']}/{birthdate['year']} -> {identity_path.name}"
        )

    original_enter = worker._enter_invisible

    def instrumented_enter(proxy_config, pw_headless, profile_dir=None, seed=None, pin=None):
        ctx_mgr, context = original_enter(
            proxy_config, pw_headless, profile_dir=profile_dir, seed=seed, pin=pin
        )
        observation.attach_context(context)
        observation.note(f"launched profile={Path(profile_dir).name if profile_dir else '-'} seed={seed}")
        return ctx_mgr, context

    worker._enter_invisible = instrumented_enter

    # `--pause-at` opens the Playwright Inspector on the *real* session: same patched build, same
    # profile and seed, same DOM as production. Its Record button emits the same selectors the
    # worker should use, which is the only way to re-record a step without guessing at a stock
    # browser's DOM. The pause happens before the stage's own settle wait, on the live page.
    original_wait = worker.wait_with_block_detection
    paused = {"done": False}
    pause_at = (getattr(args, "pause_at", None) or "").strip()

    def wait_with_pause(page, stage, *wait_args, **wait_kwargs):
        if pause_at and stage == pause_at and not paused["done"]:
            paused["done"] = True
            observation.note(f"inspector opened at stage {stage} ({_redact_url(page.url)})")
            print(f"[observe] inspector at {stage}: record, then resume the run", flush=True)
            try:
                page.pause()
            except Exception as pause_err:
                observation.note(
                    f"inspector unavailable at {stage}: {type(pause_err).__name__}: {pause_err}"
                )
        return original_wait(page, stage, *wait_args, **wait_kwargs)

    worker.wait_with_block_detection = wait_with_pause
    result = {"ok": False, "error": None}
    try:
        worker.report_status("starting", f"Observed run for {email} (proxy {config.get('proxy') or 'Direct'})")
        worker.run_signup_task(config)
        result["ok"] = True
    except Exception as exc:
        result["error"] = f"{type(exc).__name__}: {exc}"
        traceback.print_exc()
    finally:
        worker._enter_invisible = original_enter
        worker.wait_with_block_detection = original_wait

    extra = {
        "mode": "full",
        "email": email,
        "config": {k: v for k, v in config.items() if k != "password"},
        "result": result,
    }
    path = observation.save(extra)
    print(f"[observe] report written: {path}", flush=True)
    _print_summary(observation, extra)
    return 0 if result["ok"] else 1




def _print_summary(observation, extra):
    print("", flush=True)
    print("=" * 78, flush=True)
    print(f"OBSERVATION SUMMARY ({extra.get('mode')})", flush=True)
    print("=" * 78, flush=True)
    for stage in observation.stages:
        fp = stage.get("fingerprint") or {}
        nav = fp.get("nav") or {}
        win = fp.get("window") or {}
        scr = fp.get("screen") or {}
        doc = fp.get("doc") or {}
        print(f"- {stage['stage']}: {stage['url']}", flush=True)
        print(
            f"    ua={str(nav.get('ua'))[:90]}\n"
            f"    buildID={nav.get('buildID')} platform={nav.get('platform')} webdriver={nav.get('webdriver')} "
            f"plugins={len(nav.get('plugins') or [])}\n"
            f"    screen={scr.get('width')}x{scr.get('height')} avail={scr.get('availWidth')}x{scr.get('availHeight')} "
            f"outer={win.get('outerWidth')}x{win.get('outerHeight')} at ({win.get('screenX')},{win.get('screenY')}) "
            f"dpr={win.get('devicePixelRatio')}\n"
            f"    mozPaintCount={win.get('mozPaintCount')} visibility={doc.get('visibilityState')} "
            f"hasFocus={doc.get('hasFocus')} notification={(fp.get('misc') or {}).get('notificationPermission')}",
            flush=True,
        )
        audit = fp.get("audit") or {}
        patched = sorted(k for k, v in audit.items() if isinstance(v, str) and v.startswith("PATCHED"))
        if audit:
            print(
                f"    non-native getters: {patched or 'none'}\n"
                f"    pluginsTag={audit.get('pluginsTag')} isPluginArray={audit.get('pluginsIsPluginArray')} "
                f"isMimeTypeArray={audit.get('mimeTypesIsMimeTypeArray')} "
                f"ownNavProps={audit.get('ownPropsOnNavigator')} uaSaysMac={audit.get('uaSaysMac')} "
                f"platformSaysWin={audit.get('platformSaysWin')}\n"
                f"    windowPatch={json.dumps(audit.get('shadowed'))}",
                flush=True,
            )
    decisions = [r for r in observation.requests if "/API/" in (r.get("path") or "")]
    print(f"- API calls captured: {len(decisions)}", flush=True)
    for entry in decisions:
        print(f"    {entry['status']} {entry['host']}{entry['path']} :: {entry.get('body', '')[:300]}", flush=True)
    print(
        f"- requests watched: {len(observation.requests)} | console: {len(observation.console)} "
        f"| failures: {len(observation.failures)}",
        flush=True,
    )
    for entry in observation.failures[:8]:
        print(f"    FAILED {entry['url']} -> {entry['error'][:120]}", flush=True)
    if extra.get("deviceIds"):
        print(f"- device ids: {json.dumps(extra['deviceIds'])}", flush=True)
    if isinstance(extra.get("proxy"), dict) and extra["proxy"].get("server"):
        print(f"- exit: {extra['proxy'].get('server')}", flush=True)
    print("=" * 78, flush=True)


def main():
    parser = argparse.ArgumentParser(description="Observe an Outlook signup with the risk verdict captured")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--probe", action="store_true", help="load landing -> signup and dump the signal (no side effects)")
    mode.add_argument("--full", action="store_true", help="run the real signup flow with instrumentation attached")
    mode.add_argument("--vanilla", action="store_true", help="control: same fingerprint from an unpatched Firefox")
    parser.add_argument("--proxy", help="proxy as host:port[:user:pass] or scheme://host:port:user:pass")
    parser.add_argument("--handle", help="handle or full address (--full only)")
    parser.add_argument("--password", default="Password123!?", help="account password (--full only)")
    parser.add_argument("--backup-email", default="", help="backup/recovery address (--full only)")
    parser.add_argument("--first-name", default="Margaret", help="first name (--full only)")
    parser.add_argument("--last-name", default="Hall", help="last name (--full only)")
    parser.add_argument("--birthdate", default="6/15/1995", help="MM/DD/YYYY birth date (--full only)")
    parser.add_argument(
        "--auto-identity",
        action="store_true",
        help="mint a fresh name/handle/birth date/password instead of taking one on the command line",
    )
    parser.add_argument("--profile-dir", help="explicit profile directory (default: per-account under runtimeDir)")
    parser.add_argument("--runtime-dir", help="runtime directory (default: APPDATA/Build-A-Habibi)")
    parser.add_argument(
        "--profile-mode",
        default="per-account",
        choices=("per-account", "shared", "per-attempt"),
        help="how the persistent profile is scoped (default: per-account)",
    )
    parser.add_argument("--dwell", type=float, default=4.0, help="seconds to idle at each stage (default 4)")
    parser.add_argument(
        "--headless",
        action="store_true",
        help="launch headless instead of the production headful-but-parked window",
    )
    parser.add_argument(
        "--raw-entry",
        action="store_true",
        help="probe: click the entry link without the en-US re-navigation",
    )
    parser.add_argument(
        "--pause-at",
        default="",
        metavar="STAGE",
        help=(
            "full: open the Playwright Inspector (recorder) when the flow reaches STAGE "
            "(after_email, after_password, after_birthday, after_name) and wait for you to resume"
        ),
    )
    args = parser.parse_args()

    if args.full and not args.handle and not args.auto_identity:
        parser.error("--full requires --handle (or --auto-identity)")

    if args.probe:
        return run_probe(args)
    if args.vanilla:
        return run_vanilla(args)
    return run_full(args)


if __name__ == "__main__":
    sys.exit(main())
