#!/usr/bin/env python3
"""
Automated Outlook account creation worker using invisible_playwright / playwright.
Dynamically takes task configuration (JSON) for identity, proxy, credentials, and IMAP verification.
"""

import argparse
from calendar import month_name
import ctypes
from ctypes import wintypes
from datetime import date, datetime, timedelta, timezone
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
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

try:
    if sys.platform != "darwin":
        from invisible_playwright import InvisiblePlaywright
        from invisible_playwright._pw.sync_api import Locator as InvisibleLocator
        from invisible_playwright._pw.sync_api import expect as invisible_expect
        HAS_INVISIBLE = True
    else:
        HAS_INVISIBLE = False
        InvisiblePlaywright = None
        InvisibleLocator = None
        invisible_expect = None
except Exception:
    HAS_INVISIBLE = False
    InvisiblePlaywright = None
    InvisibleLocator = None
    invisible_expect = None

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
    # Enforce English (en-US) browser locale regardless of proxy geo-IP
    "intl.accept_languages": "en-US, en",
    "intl.locale.requested": "en-US",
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
}


def report_status(stage: str, message: str):
    """Emit formatted status line to stdout for Node.js parent process."""
    print(f"STATUS: {stage} {message}", flush=True)


class SignupBlockedError(Exception):
    """Microsoft explicitly rejected signup."""


def expect(locator):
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


def check_signup_blocked(page, stage):
    if page.get_by_text(SIGNUP_BLOCK_TEXT).filter(visible=True).count():
        report_status("blocked", f"Microsoft blocked account creation at stage: {stage}")
        raise SignupBlockedError(f"Account creation blocked at stage: {stage}")


def wait_with_block_detection(page, stage, min_sec=4, max_sec=9):
    seconds = random.uniform(min_sec, max_sec)
    deadline = time.monotonic() + seconds
    while True:
        check_signup_blocked(page, stage)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return
        page.wait_for_timeout(min(250, remaining * 1000))


def human_move_and_click(page, locator):
    locator.scroll_into_view_if_needed()
    locator.click()


def human_type(element, text, page=None):
    target_page = page or element.page
    human_move_and_click(target_page, element)
    time.sleep(random.uniform(0.12, 0.3))
    try:
        has_focus = element.evaluate("node => node === node.ownerDocument.activeElement")
    except Exception:
        has_focus = False
    if not has_focus:
        element.focus()

    for i, char in enumerate(text):
        target_page.keyboard.type(char)
        delay = random.uniform(0.03, 0.15)
        if char in (" ", ".", "@", "-") or (i > 0 and random.random() < 0.08):
            delay += random.uniform(0.06, 0.2)
        time.sleep(delay)


def type_and_verify(page, locator, value, field_name):
    human_type(locator, value, page=page)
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
    return page.get_by_role("combobox", name=name).or_(
        page.locator(
            f"#Birth{field.title()}Dropdown, select#Birth{field.title()}, "
            f"[id*='Birth{field.title()}' i], [data-testid*='Birth{field.title()}' i], [name*='Birth{field.title()}' i]"
        )
    ).filter(visible=True)


def _find_birthday_option_locator(page, control, label, numeric_value=None, aliases=()):
    popup_ids = control.get_attribute("aria-controls") or control.get_attribute("aria-owns")
    if popup_ids:
        popup_selector = ", ".join(f"[id={json.dumps(p)}]" for p in popup_ids.split())
        containers = [page.locator(popup_selector).filter(visible=True), page.locator(popup_selector)]
    else:
        containers = [page]

    terms = [label] + [a for a in aliases if a.lower() != label.lower()]
    if numeric_value is not None:
        terms.append(str(int(numeric_value)))
        terms.append(f"{int(numeric_value):02d}")

    for container in containers:
        options_loc = container.locator('[role="option"], fluent-option, .fui-Option')
        try:
            count = options_loc.count()
        except Exception:
            count = 0

        if count > 0:
            # 1) Match by data-value / value attribute if numeric_value is provided
            if numeric_value is not None:
                val_str = str(int(numeric_value))
                padded_str = f"{int(numeric_value):02d}"
                for attr_sel in (
                    f'[data-value="{val_str}"]',
                    f'[value="{val_str}"]',
                    f'[data-value="{padded_str}"]',
                    f'[value="{padded_str}"]',
                ):
                    attr_match = options_loc.locator(f'xpath=self::*{attr_sel}').filter(visible=True)
                    if attr_match.count() > 0:
                        return attr_match.first

            # 2) Match by text across English + localized aliases
            for term in terms:
                pat = re.compile(rf"^\s*{re.escape(term)}\s*$", re.IGNORECASE)
                matched = options_loc.filter(has_text=pat).filter(visible=True)
                if matched.count() > 0:
                    return matched.first

            # 3) Word-boundary partial match (e.g. "3 - March" or "March (3)")
            for term in terms:
                if len(term) >= 3:
                    pat = re.compile(rf"\b{re.escape(term)}\b", re.IGNORECASE)
                    matched = options_loc.filter(has_text=pat).filter(visible=True)
                    if matched.count() > 0:
                        return matched.first

            # 4) Language-agnostic ordinal index fallback (handles Indonesian / any locale)
            if numeric_value is not None:
                num = int(numeric_value)
                # Month list has 12 options (0..11) or 13 with placeholder (1..12); Day list has 28..31 or 29..32
                if count in (12, 28, 29, 30, 31):
                    idx = num - 1
                elif count in (13, 32):
                    idx = num
                else:
                    idx = num - 1 if num - 1 < count else -1
                if 0 <= idx < count:
                    return options_loc.nth(idx)

        # Fallback: standard Playwright role search without strict exact=True
        for term in terms:
            role_match = container.get_by_role("option", name=re.compile(rf"^\s*{re.escape(term)}\s*$", re.I))
            try:
                if role_match.count() > 0:
                    return role_match.first
            except Exception:
                pass

    return None


def select_birthday_option(page, control, label, numeric_value=None, aliases=()):
    control.wait_for(state="visible", timeout=15000)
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
        expect(control).to_be_enabled(timeout=15000)
        try:
            human_move_and_click(page, control)
            page.wait_for_timeout(300)
        except Exception:
            pass
        if control.get_attribute("aria-expanded") != "true":
            control.press("Space" if tag_name == "button" else "ArrowDown", timeout=15000)
            page.wait_for_timeout(300)

    option = _find_birthday_option_locator(page, control, label, numeric_value=numeric_value, aliases=aliases)
    if option is None:
        # Wait briefly and retry popup detection once in case Fluent UI mounted asynchronously
        page.wait_for_timeout(600)
        option = _find_birthday_option_locator(page, control, label, numeric_value=numeric_value, aliases=aliases)

    if option is not None:
        human_move_and_click(page, option)
        page.wait_for_timeout(200)
        return

    # Language-agnostic keyboard fallback (Home -> ArrowDown N times -> Enter)
    if numeric_value is not None:
        control.focus()
        page.keyboard.press("Home")
        time.sleep(0.1)
        for _ in range(max(0, int(numeric_value) - 1)):
            page.keyboard.press("ArrowDown")
            time.sleep(0.05)
        page.keyboard.press("Enter")
        page.wait_for_timeout(200)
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

    select_birthday_option(
        page,
        birthday_dropdown(page, "month"),
        month,
        numeric_value=month_num,
        aliases=month_aliases,
    )
    if pause_seconds > 0:
        time.sleep(pause_seconds)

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

    type_and_verify(page, year_input, str(year), "Birth year")
    year_input.press("Tab")
    background = page.locator("#middle")
    if background.is_visible():
        human_move_and_click(page, background)
    expect(year_input).to_have_value(str(year))


def fill_name_fields(page, first_name, last_name):
    first_name_input = page.get_by_role("textbox", name=re.compile(r"first\s*name", re.I)).or_(
        page.locator('#firstNameInput, input[name="FirstName"], input[autocomplete="given-name"], #FirstName')
    ).filter(visible=True).first
    first_name_input.wait_for(state="visible", timeout=15000)
    type_and_verify(page, first_name_input, first_name, "First name")

    last_name_input = page.get_by_role("textbox", name=re.compile(r"last\s*name", re.I)).or_(
        page.locator('#lastNameInput, input[name="LastName"], input[autocomplete="family-name"], #LastName')
    ).filter(visible=True).first
    last_name_input.wait_for(state="visible", timeout=15000)
    type_and_verify(page, last_name_input, last_name, "Last name")

    expect(first_name_input).to_have_value(first_name)
    expect(last_name_input).to_have_value(last_name)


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
    context = page.context
    human_move_and_click(page, link)
    deadline = time.monotonic() + timeout / 1000
    while time.monotonic() < deadline:
        for candidate in reversed(context.pages):
            if not candidate.is_closed() and SIGNUP_DESTINATION_RE.search(candidate.url):
                candidate.wait_for_load_state("domcontentloaded", timeout=15000)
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


def fetch_verification_code_from_imap(imap_config, minutes_back=10, verbose=True, skip=()):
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
        mail.select("INBOX")
        since = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%d-%b-%Y")
        status, data = mail.search(None, f'(UNSEEN SINCE {since})')
        msg_ids = data[0].split() if (status == "OK" and data and data[0]) else []
        if not msg_ids:
            return None

        cutoff = datetime.now(timezone.utc) - timedelta(minutes=minutes_back)
        code = None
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
                mail.store(msg_id, "+FLAGS", "\\Seen")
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
    escalated = False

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

        # Two silent attempts are enough. Escalate to the user instead of failing the task,
        # otherwise a solvable captcha costs a proxy rotation and a whole retry cycle.
        if press_attempts >= 2 and not escalated and window_ctrl is not None and window_ctrl.is_hidden:
            escalated = True
            report_status(
                "captcha_manual",
                "CAPTCHA is resisting automation — showing the browser so it can be completed manually...",
            )
            try:
                window_ctrl.reveal()
            except Exception:
                pass

    if not has_challenge_frame(page):
        report_status("captcha_cleared", "CAPTCHA challenge cleared.")
        return True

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


def _poll_imap_for_code(imap_config, max_seconds=150, skip=()):
    if not imap_config or not imap_config.get("email"):
        return None
    deadline = time.monotonic() + max_seconds
    while time.monotonic() < deadline:
        code = fetch_verification_code_from_imap(imap_config, verbose=False, skip=skip)
        if code:
            return code
        time.sleep(6)
    return None


def handle_verification_code_screen(page, imap_config, timeout=180):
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
            code = fetch_verification_code_from_imap(imap_config, verbose=verbose)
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
                w = rect.right - rect.left
                h = rect.bottom - rect.top
                if w >= 200 and h >= 150:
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


DIAG_DIR = Path(
    os.environ.get("TEMP") or os.environ.get("TMP") or os.path.expanduser("~"),
    "habibi-diag",
)

PROXY_FAILURE_RE = re.compile(
    r"net::err_(?:proxy|tunnel|connection_(?:reset|refused|closed|aborted))|proxy|"
    r"soft block|access denied|too many (?:requests|attempts)",
    re.IGNORECASE,
)


def capture_failure_artifacts(browser_context, label="outlook"):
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
        report_status("diag", f"{path} | {sanitize_recording_url(page.url)}")
        return str(path)
    except Exception:
        return None


def classify_failure(exc, stage="") -> str:
    """Map a worker exception to a stable failure code the desktop app can retry on."""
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
    use_win_park = sys.platform == "win32" and HAS_INVISIBLE
    window_ctrl = BrowserWindowController(hide_initially=hide_browser, show_signal_path=show_signal_path) if use_win_park else None

    month_val = birthdate.get("month", 6)
    month_name_str = MONTH_NAMES[month_val] if isinstance(month_val, int) and 1 <= month_val <= 12 else str(month_val)
    day_str = str(birthdate.get("day", 15))
    year_str = str(birthdate.get("year", 1995))

    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    proxy_label = proxy_config["server"] if proxy_config else "Direct (no proxy)"
    imap_label = imap_config.get("email") if (imap_config and imap_config.get("email")) else "None (manual)"
    report_status(
        "starting",
        f"Starting signup for {handle}@outlook.com | Proxy: {proxy_label} | IMAP: {imap_label} | Hidden: {hide_browser}",
    )

    def execute_flow(browser_context):
        try:
            browser_context.set_extra_http_headers({"Accept-Language": "en-US,en;q=0.9"})
        except Exception:
            pass
        page = browser_context.new_page()

        # Step 1: Proxy check if configured
        if proxy_config:
            report_status("proxy_check", f"Step 1/10: Testing proxy connection ({proxy_config['server']})...")
            try:
                page.goto("https://httpbin.org/ip", wait_until="domcontentloaded", timeout=20000)
                ip_text = (page.inner_text("body") or "").strip().replace("\n", " ")[:120]
                report_status("proxy_ok", f"Proxy check succeeded: {ip_text}")
            except Exception as proxy_err:
                report_status("proxy_warn", f"Proxy IP check timed out/failed ({type(proxy_err).__name__}), continuing anyway...")

        # Step 2: Open Outlook landing
        report_status("landing", "Step 2/10: Navigating to Microsoft Outlook login page...")
        page.goto(
            "https://www.microsoft.com/en-us/microsoft-365/outlook/log-in",
            wait_until="domcontentloaded",
            timeout=45000
        )
        time.sleep(random.uniform(0.8, 1.5))
        human_scroll(page)

        # Step 3: Click Create Account
        report_status("signup_page", "Step 3/10: Clicking 'Create free account' link...")
        entry_link = find_entry_link(page)
        signup_page = open_signup_page(page, entry_link)
        report_status("signup_loaded", f"Signup page loaded: {sanitize_recording_url(signup_page.url)}")
        check_signup_blocked(signup_page, "opening")

        # Step 4: Email
        report_status("email", f"Step 4/10: Entering email handle ({handle}@outlook.com)...")
        email_input = find_signup_input(signup_page, "email")
        type_and_verify(signup_page, email_input, handle, "Email")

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
        report_status("password", "Step 5/10: Entering account password...")
        password_input = find_signup_input(signup_page, "password")
        type_and_verify(signup_page, password_input, password, "Password")

        human_move_and_click(signup_page, signup_page.locator('button[data-testid="primaryButton"]'))
        wait_with_block_detection(signup_page, "after_password", 4, 8)

        # Step 6: Birthday & Name
        report_status("birthday", f"Step 6/10: Entering birth date ({month_name_str} {day_str}, {year_str})...")
        fill_birthday(signup_page, month=month_name_str, day=day_str, year=year_str, pause_seconds=random.uniform(0.6, 1.2))
        human_move_and_click(signup_page, signup_page.get_by_test_id("primaryButton"))
        wait_with_block_detection(signup_page, "after_birthday", 4, 8)

        report_status("name", f"Step 6/10: Entering full name ({first_name} {last_name})...")
        fill_name_fields(signup_page, first_name, last_name)
        opt_in = signup_page.locator("#marketingOptIn").first
        if opt_in.is_visible() and opt_in.is_checked():
            human_move_and_click(signup_page, opt_in)
        human_move_and_click(signup_page, signup_page.get_by_test_id("primaryButton"))
        wait_with_block_detection(signup_page, "after_name", 3, 6)

        # Step 7: Captcha
        time.sleep(2)
        if has_challenge_frame(signup_page):
            solve_captcha_interactively(signup_page, window_ctrl=window_ctrl)
        else:
            report_status("captcha_none", "Step 7/10: No CAPTCHA challenge detected; continuing...")

        # Step 8: Backup Email & Verification Code
        signup_page.wait_for_load_state("domcontentloaded")
        time.sleep(2)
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
        verified = handle_verification_code_screen(signup_page, imap_config)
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
                    capture_failure_artifacts(context, "outlook")
                    raise
            finally:
                browser.close()

    # Use InvisiblePlaywright if available, otherwise fall back to regular Playwright
    if HAS_INVISIBLE:
        report_status("browser_launch", "Launching browser...")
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
                try:
                    execute_flow(browser)
                except Exception:
                    capture_failure_artifacts(browser, "outlook")
                    raise
            finally:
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
        print("RESULT: " + json.dumps({"ok": False, "code": "proxy", "message": str(exc)}), flush=True)
        report_status("blocked", str(exc))
        sys.exit(2)
    except Exception as exc:
        print(
            "RESULT: " + json.dumps({"ok": False, "code": classify_failure(exc), "message": f"{type(exc).__name__}: {exc}"}),
            flush=True,
        )
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
