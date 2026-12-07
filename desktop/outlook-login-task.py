"""Drive one account's isolated Chromium session and its OAuth attempts."""

import email
import email.policy
from enum import Enum
import imaplib
import queue
import re
import ssl
import sys
import threading
import time
import json
from email.utils import getaddresses
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

IDENTITY_HOSTS = {"login.microsoftonline.com", "login.live.com", "account.live.com", "account.microsoft.com"}
CODE_SENDER = "account-security-noreply@accountprotection.microsoft.com"
ACCOUNT_MENTION = re.compile(r"for (?:the |your )?(?:personal )?Microsoft account\s+([^\s<>]+@[^\s<>]+)", re.I)
CODE = re.compile(r"\b(?:single-use code|verification code|security code|your code|code)\b[^0-9]{0,30}(\d{6,8})\b", re.I)
EMAIL_CHOICE = re.compile(r"^(?:send\s+(?:a\s+)?code\s+to|email(?:\s+(?:a\s+)?code)?(?:\s+to)?)\s*:?\s*([^\s<>]+@[^\s<>]+)$", re.I)
INVISIBLE_LABEL_MARKS = str.maketrans("", "", "\u200b\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\ufeff")
OUTLOOK_READ_SCOPES = {"offline_access", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Mail.Read"}
OUTLOOK_CONSENT_SCOPES = {
    "read": OUTLOOK_READ_SCOPES,
    "deletion": {"offline_access", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Mail.ReadWrite"},
    "setup": OUTLOOK_READ_SCOPES | {"https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send"},
}
CODE_WAIT_SECONDS = 5 * 60
CODE_POLL_SECONDS = 4
READY_SECONDS = 25
TRANSITION_SECONDS = 30


def microsoft_page(url):
    target = urlsplit(url)
    return (target.scheme == "https" and target.hostname in IDENTITY_HOSTS
            and target.port in (None, 443) and not target.username)


def same_callback(url, redirect):
    target = urlsplit(url)
    return (target.scheme, target.netloc, target.path) == (redirect.scheme, redirect.netloc, redirect.path)


def consumer_login(url, client_id):
    page = urlsplit(url)
    return (microsoft_page(url) and page.hostname == "login.live.com"
            and page.path.lower() in {"/oauth20_authorize.srf", "/ppsecure/post.srf"}
            and parse_qs(page.query).get("client_id") == [client_id])


def is_our_consent(url, authorization, mode="read"):
    if not isinstance(mode, str):
        return False
    expected_scopes = OUTLOOK_CONSENT_SCOPES.get(mode)
    if expected_scopes is None or not microsoft_page(authorization.geturl()):
        return False
    page = urlsplit(url)
    if not (microsoft_page(url) and page.hostname == "account.live.com" and page.path.lower() == "/consent/update"):
        return False
    params = parse_qs(authorization.query)
    client_ids = params.get("client_id", [])
    requested_scopes = params.get("scope", [])
    if len(client_ids) != 1 or len(requested_scopes) != 1 or set(requested_scopes[0].split()) != expected_scopes:
        return False
    destinations = parse_qs(page.query).get("ru", [])
    if len(destinations) != 1 or not consumer_login(destinations[0], client_ids[0]):
        return False
    destination = urlsplit(destinations[0])
    scopes = parse_qs(destination.query).get("scope")
    return destination.path.lower() == "/oauth20_authorize.srf" and (
        scopes is None or (len(scopes) == 1 and set(scopes[0].split()) == expected_scopes)
    )


def fill_observed_password(field, password, client_id):
    return field.evaluate(
        """(field, {password, clientId}) => {
            const url = new URL(field.ownerDocument.URL);
            if (url.origin !== 'https://login.live.com' ||
                !['/oauth20_authorize.srf', '/ppsecure/post.srf'].includes(url.pathname.toLowerCase()) ||
                url.searchParams.get('client_id') !== clientId ||
                field.id !== 'passwordEntry' || field.type !== 'password' || field.name !== 'passwd' ||
                field.disabled || field.readOnly || field.getClientRects().length === 0) return false;
            const view = field.ownerDocument.defaultView;
            Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value').set.call(field, password);
            field.dispatchEvent(new view.Event('input', {bubbles: true}));
            field.dispatchEvent(new view.Event('change', {bubbles: true}));
            return field.value === password;
        }""",
        {"password": password, "clientId": client_id},
        timeout=2500
    )


def set_window_visible(page, visible):
    from playwright.sync_api import Error as BrowserError
    session = None
    try:
        session = page.context.new_cdp_session(page)
        window = session.send("Browser.getWindowForTarget")
        session.send("Browser.setWindowBounds", {
            "windowId": window["windowId"], "bounds": {"windowState": "normal" if visible else "minimized"}
        })
        if visible:
            page.bring_to_front()
        return True
    except BrowserError:
        return False
    finally:
        if session is not None:
            try:
                session.detach()
            except BrowserError:
                pass


def launch_browser(playwright, proxy, show_window):
    args = ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"]
    if not show_window:
        args.append("--start-minimized")
    return playwright.chromium.launch(
        headless=False, timeout=12000, chromium_sandbox=True, proxy=proxy,
        args=args
    )


def matches_address(masked, address):
    masked = masked.strip(".,;:")
    pattern = ".*".join(re.escape(part) for part in re.split(r"[*•●…]+", masked))
    return re.fullmatch(pattern, address, re.I) is not None


def matching_backup_options(surface, backup_address):
    options = []
    candidates = surface.locator("button, a, [role='button'], [role='radio'], [role='option'], label")
    for node in candidates.all():
        if not node.is_visible() or not node.is_enabled():
            continue
        labels = (node.get_attribute("aria-label", timeout=500), node.inner_text(timeout=500))
        masks = []
        for label in labels:
            if label:
                normalized = " ".join(label.translate(INVISIBLE_LABEL_MARKS).split())
                match = EMAIL_CHOICE.fullmatch(normalized)
                if match:
                    masks.append(match.group(1).strip(".,;:"))
        if not masks or not all(
            mask.rpartition("@")[2].casefold() == backup_address.rpartition("@")[2].casefold()
            and matches_address(mask, backup_address) for mask in masks
        ):
            continue
        if options:
            handle = node.element_handle(timeout=500)
            try:
                # Microsoft can expose a clickable row and a nested element with the same label.
                if any(parent.evaluate("(parent, child) => parent.contains(child)", handle, timeout=500)
                       for parent in options):
                    continue
            finally:
                handle.dispose()
        options.append(node)
    return options


class BackupInboxError(Exception):
    pass


def backup_connection(backup):
    server = backup["server"]
    tls = ssl.create_default_context()
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    if server["security"] == "tls":
        return imaplib.IMAP4_SSL(server["host"], server["port"], ssl_context=tls, timeout=6)
    else:
        connection = imaplib.IMAP4(server["host"], server["port"], timeout=6)
        if server["security"] == "starttls":
            try:
                connection.starttls(tls)
            except Exception:
                connection.shutdown()
                raise
        return connection


def mailbox_number(mailbox, name):
    _, values = mailbox.response(name)
    if not values or not values[0] or not re.fullmatch(rb"[1-9][0-9]*", values[0]):
        raise imaplib.IMAP4.error("Backup inbox freshness metadata is unavailable")
    return int(values[0])


def code_watermark(backup, stop):
    if stop.is_set():
        return None
    with backup_connection(backup) as mailbox:
        mailbox.login(backup["email"], backup["password"])
        if mailbox.select("INBOX", readonly=True)[0] != "OK":
            raise imaplib.IMAP4.error("Backup inbox could not be selected")
        return {"validity": mailbox_number(mailbox, "UIDVALIDITY"), "next_uid": mailbox_number(mailbox, "UIDNEXT")}


def find_code(backup, recipient, outlook, since, shared, stop, watermark=None, diagnostic=None):
    def rejected(reason):
        if diagnostic is not None:
            priority = {"code_before_request": 1, "code_wrong_account": 2, "code_unidentified_account": 2,
                        "code_unrecognized": 3, "code_ambiguous": 4}
            if priority[reason] >= priority.get(diagnostic.get("reason"), 0):
                diagnostic["reason"] = reason
    with backup_connection(backup) as mailbox:
        mailbox.login(backup["email"], backup["password"])
        if mailbox.select("INBOX", readonly=True)[0] != "OK":
            raise imaplib.IMAP4.error("Backup inbox could not be selected")
        if watermark and mailbox_number(mailbox, "UIDVALIDITY") != watermark["validity"]:
            raise imaplib.IMAP4.error("Backup inbox changed after the verification request")
        quoted = '"' + recipient.replace('\\', '\\\\').replace('"', '\\"') + '"'
        status, result = mailbox.uid("SEARCH", None, "FROM", CODE_SENDER)
        if status != "OK":
            raise imaplib.IMAP4.error("Backup inbox search failed")
        if not result:
            return None
        # SEARCH order is not a message-age guarantee; include every response part.
        all_uids = set(b" ".join(part for part in result if isinstance(part, bytes)).split())
        targeted = set()
        try:
            target_status, parts = mailbox.uid("SEARCH", None, "FROM", CODE_SENDER, "TO", quoted)
            if target_status == "OK":
                targeted.update(b" ".join(part for part in (parts or []) if isinstance(part, bytes)).split())
        except imaplib.IMAP4.error:
            pass  # The broad search still checks all supported recipient headers below.
        uids = sorted(targeted, key=int, reverse=True) + sorted(all_uids - targeted, key=int, reverse=True)
        candidates = set()
        for uid in uids[:50]:
            if stop.is_set():
                return None
            if watermark and int(uid) < watermark["next_uid"]:
                rejected("code_before_request")
                continue
            status, parts = mailbox.uid("FETCH", uid, "(INTERNALDATE RFC822.SIZE BODY.PEEK[]<0.131072>)")
            if status != "OK":
                raise imaplib.IMAP4.error("Backup inbox message fetch failed")
            for part in parts:
                if not isinstance(part, tuple):
                    continue
                received = imaplib.Internaldate2tuple(part[0])
                # IMAP INTERNALDATE has whole-second precision. A pre-send UID watermark
                # distinguishes newly arrived mail from old mail in that same second.
                earliest = int(since) if watermark else since
                if not received or not earliest <= time.mktime(received) <= time.time() + 30:
                    rejected("code_before_request")
                    continue
                message = email.message_from_bytes(part[1], policy=email.policy.default)
                senders = [address.lower() for _, address in getaddresses(message.get_all("From", []))]
                if senders != [CODE_SENDER]:
                    continue
                headers = ("To", "Cc", "Delivered-To", "X-Original-To", "Envelope-To")
                recipients = {address.lower() for _, address in getaddresses([
                    value for header in headers for value in message.get_all(header, [])
                ])}
                if recipient.lower() not in recipients:
                    continue
                body = message.get_body(preferencelist=("plain", "html"))
                if body is None:
                    continue
                text = body.get_content()
                if body.get_content_type() == "text/html":
                    from html import unescape
                    text = unescape(re.sub(r"<[^>]+>", " ", text))
                identities = ACCOUNT_MENTION.findall(text.translate(INVISIBLE_LABEL_MARKS))
                matches = [identity for identity in identities if matches_address(identity, outlook)]
                if identities and len(identities) != len(matches):
                    rejected("code_wrong_account")
                    continue
                if shared and not any(re.search(r"[a-z0-9]", identity.split("@", 1)[0], re.I) for identity in matches):
                    rejected("code_unidentified_account")
                    continue
                codes = set(CODE.findall(re.sub(r"https?://\S+", "", text)))
                if not codes:
                    rejected("code_unrecognized")
                candidates.update(codes)
                if len(candidates) > 1:
                    rejected("code_ambiguous")
                    return None
        return next(iter(candidates), None)


def visible_control(locator):
    visible = [control for control in locator.all() if control.is_visible()]
    return visible[0] if len(visible) == 1 else None


def ready_controls(locator, editable=False):
    control = visible_control(locator)
    if not control or not control.is_enabled() or (editable and not control.is_editable()):
        return None
    return control


def named_buttons(surface, names):
    label = re.compile(r"^(?:" + "|".join(re.escape(name) for name in names) + r")$", re.I)
    return surface.get_by_role("button", name=label)


def named_control(surface, names):
    return ready_controls(named_buttons(surface, names))


def input_control(surface, selector, fallback=None):
    inputs = surface.locator(selector)
    if fallback and not any(field.is_visible() for field in inputs.all()):
        inputs = surface.locator(fallback)
    return ready_controls(inputs, editable=True)


class _BuiltinPageState(str, Enum):
    EMAIL = "EMAIL"
    PASSWORD = "PASSWORD"
    PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED"
    RECOVERY_METHOD_SELECTION = "RECOVERY_METHOD_SELECTION"
    RECOVERY_CODE = "RECOVERY_CODE"
    NEW_PASSWORD = "NEW_PASSWORD"
    PASSWORD_RECOVERY = "PASSWORD_RECOVERY"
    RECOVERY_REVIEW = "RECOVERY_REVIEW"
    PASSWORD_UPDATED = "PASSWORD_UPDATED"
    EMAIL_VERIFICATION = "EMAIL_VERIFICATION"
    EMAIL_METHOD_SELECTION = "EMAIL_METHOD_SELECTION"
    CODE = "CODE"
    KMSI = "KMSI"
    AUTHENTICATED = "AUTHENTICATED"
    SIGNED_OUT = "SIGNED_OUT"
    SECURITY = "SECURITY"
    TWO_FACTOR_ON = "TWO_FACTOR_ON"
    TWO_FACTOR_OFF = "TWO_FACTOR_OFF"
    TWO_FACTOR_SETUP = "TWO_FACTOR_SETUP"
    APP_PASSWORD_MANAGEMENT = "APP_PASSWORD_MANAGEMENT"
    APP_PASSWORD_RESULT = "APP_PASSWORD_RESULT"
    APP_PASSWORD_UNAVAILABLE = "APP_PASSWORD_UNAVAILABLE"
    APP_PASSWORD_CREATION_FAILED = "APP_PASSWORD_CREATION_FAILED"
    REAUTHENTICATION = "REAUTHENTICATION"
    MANUAL_CHALLENGE = "MANUAL_CHALLENGE"
    LOOKUP_ERROR = "LOOKUP_ERROR"
    RATE_LIMIT = "RATE_LIMIT"
    SERVICE_ERROR = "SERVICE_ERROR"
    CODE_REJECTED = "CODE_REJECTED"
    LOGIN_ERROR = "LOGIN_ERROR"
    UNKNOWN = "UNKNOWN"


_BUILTIN_CODE_SELECTOR = (
    "input[name='otc'], #iOttText, input[autocomplete='one-time-code'], input[type='tel'], "
    "input[aria-label*='code' i]:not([readonly]), input[name*='code' i]:not([readonly]), "
    "input[id*='code' i]:not([readonly]), input[maxlength='1'][inputmode='numeric'], input[type='text'][maxlength='1']"
)
_BUILTIN_CREATE_SELECTOR = (
    "#AddAppPassword, a:has-text('Create a new app password'), button:has-text('Create a new app password'), "
    "a:has-text('Create app password'), button:has-text('Create app password'), "
    "input[value='Create a new app password'], input[value='Create app password']"
)
_BUILTIN_RESULT_SELECTOR = (
    "#idAppPasswordValue, #appPasswordValue, .apppassword, [data-testid='app-password-value'], "
    "input[aria-label*='app password' i], textarea[aria-label*='app password' i], "
    "input[name='AppPassword'], input[id='appPassword']"
)
_BUILTIN_NEW_PASSWORD_SELECTOR = (
    "input[autocomplete='new-password'], input[name='NewPassword' i], input[name='ConfirmPassword' i], "
    "input[type='password'][aria-label*='new password' i], #iRetypePassword"
)
_BUILTIN_EMAIL_METHOD_PATTERN = re.compile(
    r"^\s*(?:send\s+(?:a\s+)?code\s+to|email(?:\s+(?:a\s+)?code)?(?:\s+to)?)\s*:?\s*([^\s<>]+@[^\s<>]+)",
    re.I,
)
_BUILTIN_PASSWORD_RESET_STATES = {
    _BuiltinPageState.PASSWORD_CHANGE_REQUIRED,
    _BuiltinPageState.RECOVERY_METHOD_SELECTION,
    _BuiltinPageState.RECOVERY_CODE,
    _BuiltinPageState.NEW_PASSWORD,
    _BuiltinPageState.PASSWORD_RECOVERY,
    _BuiltinPageState.RECOVERY_REVIEW,
    _BuiltinPageState.PASSWORD_UPDATED,
}


def _builtin_email_method_options(surface):
    choices = []
    for node in surface.locator("button, a, [role='button'], [role='radio'], [role='option'], label").all():
        try:
            if not node.is_visible():
                continue
            label = (node.get_attribute("aria-label", timeout=500) or node.inner_text(timeout=500) or "").strip()
            match = _BUILTIN_EMAIL_METHOD_PATTERN.match(label)
            if match:
                choices.append((node, match.group(1).strip(".,;")))
        except Exception:
            continue
    return choices


def _builtin_visible(page, selector):
    try:
        return any(node.is_visible() for node in page.locator(selector).all())
    except Exception:
        return False


def _builtin_body_text(page):
    try:
        return page.locator("body").inner_text(timeout=1000).lower()
    except Exception:
        return ""


def _builtin_password_recovery_state(page, body):
    url = urlsplit(page.url)
    if "review your security info" in body and _builtin_visible(page, "#iReviewProofsViewAction"):
        return _BuiltinPageState.RECOVERY_REVIEW
    if any(s in body for s in ("password updated", "your password has been changed")) and _builtin_visible(page, "#iFinishViewAction"):
        return _BuiltinPageState.PASSWORD_UPDATED
    if "set a new password" in body and _builtin_visible(page, "#iPasswordViewAction") and _builtin_visible(page, "input[type='password']"):
        return _BuiltinPageState.NEW_PASSWORD
    reset_route = (
        url.hostname in IDENTITY_HOSTS
        and bool(re.search(
            r"/(?:password/(?:reset|change)|resetpassword|changepassword|passwordreset|passwordchange|common/password|acsr)(?:[/.]|$)",
            url.path,
            re.I,
        ))
    )
    mandatory = any(s in body for s in (
        "you must change your password", "you need to change your password",
        "you have to change your password", "you must reset your password",
        "you need to reset your password", "password has expired", "password expired",
        "update your password to continue", "change your password to continue",
    ))
    if _builtin_visible(page, _BUILTIN_NEW_PASSWORD_SELECTOR):
        return _BuiltinPageState.NEW_PASSWORD
    warning = re.sub(r"\s+", " ", body)
    if (
        "help us secure your account" in warning
        and _builtin_visible(page, "#iLandingViewAction")
        and ("credentials are at risk" in warning or "unusual activity on your microsoft account" in warning)
        and "change your password" in warning
    ):
        return _BuiltinPageState.PASSWORD_CHANGE_REQUIRED
    reset_titles = (
        "reset your password", "change your password", "create a new password",
        "choose a new password", "recover your account", "account recovery",
    )
    heading = ""
    try:
        if any(title in body for title in reset_titles):
            heading = " ".join(
                node.inner_text(timeout=500).lower()
                for node in page.locator("h1, h2, [role='heading']").all()
                if node.is_visible()
            )
    except Exception:
        pass
    reset_heading = any(title in heading for title in reset_titles)
    if reset_heading and _builtin_visible(page, "input[type='password']"):
        return _BuiltinPageState.NEW_PASSWORD
    if not (reset_route or mandatory or reset_heading):
        return None
    if _builtin_visible(page, _BUILTIN_CODE_SELECTOR) and any(s in body for s in ("code", "verify")):
        return _BuiltinPageState.RECOVERY_CODE
    if _builtin_email_method_options(page) or any(s in body for s in (
        "how would you like to get your security code", "how do you want to get your code",
        "choose a verification method", "choose how to verify",
    )):
        return _BuiltinPageState.RECOVERY_METHOD_SELECTION
    if mandatory:
        return _BuiltinPageState.PASSWORD_CHANGE_REQUIRED
    return _BuiltinPageState.PASSWORD_RECOVERY


def _builtin_detect_page_raw(page):
    body = _builtin_body_text(page)
    if (
        urlsplit(page.url).hostname in ("login.live.com", "account.live.com", "account.microsoft.com", "outlook.live.com")
        and any(text in body for text in ("you have signed out", "you've signed out", "you are now signed out"))
    ):
        return _BuiltinPageState.SIGNED_OUT
    if any(s in body for s in ("issue looking up your account", "couldn't find an account", "account doesn't exist", "account does not exist")):
        return _BuiltinPageState.LOOKUP_ERROR
    if any(s in body for s in (
        "too many requests", "too many attempts", "too many codes", "too many sign-in",
        "reached your limit", "try again later", "too many times", "limit exceeded", "limit with this sign-in method",
    )):
        return _BuiltinPageState.RATE_LIMIT
    if any(s in body for s in ("service unavailable", "temporarily unavailable", "there's a temporary problem", "something went wrong", "we're having trouble")):
        return _BuiltinPageState.SERVICE_ERROR
    if any(s in body for s in ("code has expired", "code is expired", "code is incorrect", "incorrect code", "code didn't work", "code doesn't match")):
        return _BuiltinPageState.CODE_REJECTED
    recovery = _builtin_password_recovery_state(page, body)
    if recovery is not None:
        return recovery
    if any(s in body for s in ("password is incorrect", "incorrect password", "account or password is incorrect")):
        return _BuiltinPageState.LOGIN_ERROR
    if (
        any(s in body for s in (
            "approve a request", "approve sign in", "approve sign-in", "account has been locked",
            "account has been temporarily suspended", "help us beat the robots",
            "security info change is still pending", "use your passkey", "scan the qr code",
        ))
        or _builtin_visible(page, "iframe[src*='captcha'], #hipEnforcementContainer")
    ):
        return _BuiltinPageState.MANUAL_CHALLENGE
    if (
        _builtin_visible(page, _BUILTIN_CODE_SELECTOR)
        and "code" in body
        and any(s in body for s in ("authenticator app", "text message", "sent to your phone", "sent to your mobile"))
    ):
        return _BuiltinPageState.MANUAL_CHALLENGE
    if "app passwords aren't available" in body or "app passwords are not available" in body or "app passwords are unavailable" in body:
        return _BuiltinPageState.APP_PASSWORD_UNAVAILABLE
    if any(s in body for s in ("couldn't create an app password", "could not create an app password", "app password creation failed")):
        return _BuiltinPageState.APP_PASSWORD_CREATION_FAILED
    if ("send a code to" in body or "almost there" in body or "email" in body) and _builtin_email_method_options(page):
        return _BuiltinPageState.EMAIL_METHOD_SELECTION
    if "stay signed in" in body:
        return _BuiltinPageState.KMSI
    if _builtin_visible(page, _BUILTIN_CODE_SELECTOR) and any(s in body for s in ("code", "verify")):
        return _BuiltinPageState.CODE
    if _builtin_visible(page, "input[type='password']"):
        if not _builtin_visible(page, _BUILTIN_RESULT_SELECTOR):
            return _BuiltinPageState.PASSWORD
    if any(s in body for s in ("verify your email", "verify your identity", "help us protect your account")):
        return _BuiltinPageState.EMAIL_VERIFICATION
    if _builtin_visible(page, "input[type='email'], input[name='loginfmt']"):
        return _BuiltinPageState.EMAIL
    if _builtin_visible(page, _BUILTIN_RESULT_SELECTOR) or ("app password" in body and any(s in body for s in ("your new app password", "use this app password", "app password created"))):
        return _BuiltinPageState.APP_PASSWORD_RESULT
    if re.search(r"two[- ]step verification\s*(?:is\s+)?(?:turned\s+)?on\b", body) or _builtin_visible(page, "#toggleTfaLink:has-text('Turn off')"):
        return _BuiltinPageState.TWO_FACTOR_ON
    if re.search(r"two[- ]step verification\s*(?:is\s+)?(?:turned\s+)?off\b", body) or _builtin_visible(page, "#toggleTfaLink:has-text('Turn on')"):
        return _BuiltinPageState.TWO_FACTOR_OFF
    if _builtin_visible(page, _BUILTIN_CREATE_SELECTOR):
        return _BuiltinPageState.APP_PASSWORD_MANAGEMENT
    if _builtin_visible(page, "#EnableTfaSubmit, #iProofOptions, #EmailAddress, #EnableTfaFinish, #iOptTfaEnabledRecoveryCodeNext, #iOptTfaEnabledNext") or "set up two-step verification" in body:
        return _BuiltinPageState.TWO_FACTOR_SETUP
    if any(s in body for s in ("sign in again", "please sign in", "verify it's you")):
        return _BuiltinPageState.REAUTHENTICATION
    host = urlsplit(page.url).hostname
    if host in ("account.microsoft.com", "account.live.com") and any(s in body for s in ("advanced security options", "manage how i sign in", "security basics", "additional security", "app passwords")):
        return _BuiltinPageState.SECURITY
    if host in ("account.microsoft.com", "account.live.com", "outlook.live.com") and _builtin_visible(page, "a:has-text('Sign out'), button:has-text('Sign out'), [data-testid='account-manager'], #mectrl_headerPicture, [aria-label*='Account manager' i], [aria-label*='New mail' i], [aria-label*='New message' i]"):
        return _BuiltinPageState.AUTHENTICATED
    if host == "outlook.live.com" and _builtin_visible(page, ":text-is('Enable forwarding'), button:has-text('Add rule')"):
        return _BuiltinPageState.AUTHENTICATED
    return _BuiltinPageState.UNKNOWN


def _builtin_authentication_surface(page):
    main_state = _builtin_detect_page_raw(page)
    blocking = {
        _BuiltinPageState.LOOKUP_ERROR,
        _BuiltinPageState.RATE_LIMIT,
        _BuiltinPageState.SERVICE_ERROR,
        _BuiltinPageState.CODE_REJECTED,
        _BuiltinPageState.LOGIN_ERROR,
        _BuiltinPageState.MANUAL_CHALLENGE,
    } | _BUILTIN_PASSWORD_RESET_STATES
    if main_state in blocking:
        return page
    interactive = blocking | {
        _BuiltinPageState.EMAIL_METHOD_SELECTION,
        _BuiltinPageState.EMAIL_VERIFICATION,
        _BuiltinPageState.CODE,
        _BuiltinPageState.KMSI,
        _BuiltinPageState.PASSWORD,
        _BuiltinPageState.EMAIL,
        _BuiltinPageState.REAUTHENTICATION,
    }
    first_interactive = None
    for frame in getattr(page, "frames", []):
        try:
            if frame.parent_frame is None or not frame.frame_element().is_visible():
                continue
            host = urlsplit(frame.url).hostname
            if frame.url == "about:blank":
                host = urlsplit(frame.parent_frame.url).hostname
            if host not in IDENTITY_HOSTS:
                continue
            frame_state = _builtin_detect_page_raw(frame)
            if frame_state in blocking:
                return frame
            if first_interactive is None and frame_state in interactive:
                first_interactive = frame
        except Exception:
            continue
    return first_interactive if first_interactive is not None else page


def _builtin_detect_page(page):
    return _builtin_detect_page_raw(_builtin_authentication_surface(page))


_PAGE_CLASSIFIER = (_BUILTIN_CODE_SELECTOR, _BuiltinPageState, _builtin_authentication_surface, _builtin_detect_page)


def classify(surface, client_id, PageState, detect_page):
    if (urlsplit(surface.url).hostname == "account.live.com"
            and urlsplit(surface.url).path.lower() == "/consent/update"):
        return "CONSENT"
    current = detect_page(surface)
    if not consumer_login(surface.url, client_id):
        return current.value
    if current in (PageState.UNKNOWN, PageState.EMAIL, PageState.REAUTHENTICATION, PageState.EMAIL_METHOD_SELECTION):
        if surface.locator("#proof-confirmation-email-input").filter(visible=True).count():
            return "EMAIL_VERIFICATION"
    if current == PageState.UNKNOWN:
        for selector, state in (
            ("#passwordEntry[type='password'][name='passwd']", "PASSWORD"),
            ("#codeEntry-0[maxlength='1']", "CODE")
        ):
            if surface.locator(selector).filter(visible=True).count():
                return state
        if surface.get_by_text(re.compile(r"^Almost there[.!]?$", re.I)).filter(visible=True).count():
            return "EMAIL_METHOD_SELECTION"
    return current.value


def run(page, request, stop, show, stage, blocked):
    CODE_SELECTOR, PageState, authentication_surface, detect_page = _PAGE_CLASSIFIER
    from playwright.sync_api import Error as BrowserError, TimeoutError as BrowserTimeout

    authorization = urlsplit(request["url"])
    authorization_params = parse_qs(authorization.query)
    redirect = urlsplit(authorization_params["redirect_uri"][0])
    client_id = authorization_params.get("client_id", [""])[0]
    email_address = request["email"]
    backup_email = request.get("backupEmail")
    backup = request.get("backup")
    context = page.context
    prompt = None
    ready_until = time.monotonic() + READY_SECONDS
    last_wait = None
    pending = None
    seen = set()
    challenge = None
    challenge_watermark = None
    challenge_started = None
    code_until = None
    code_result = None
    code_wait = "code"
    lookup = None
    next_poll = 0
    manual = False
    returned = False

    owner_states = {
        "MANUAL_CHALLENGE", "PASSWORD_CHANGE_REQUIRED", "PASSWORD_RECOVERY", "RECOVERY_METHOD_SELECTION",
        "RECOVERY_CODE", "NEW_PASSWORD", "RECOVERY_REVIEW", "PASSWORD_UPDATED", "TWO_FACTOR_SETUP"
    }
    rejection = {"LOGIN_ERROR": 9, "CODE_REJECTED": 21, "RATE_LIMIT": 22, "SERVICE_ERROR": 23, "LOOKUP_ERROR": 24}
    later = {"KMSI", "REAUTHENTICATION", "CONSENT", "CALLBACK"}
    after_password = later | {"EMAIL_METHOD_SELECTION", "EMAIL_VERIFICATION", "CODE"}

    def waiting(name):
        nonlocal last_wait
        if last_wait != name:
            stage(name)
            last_wait = name

    def submit(surface, current_url, control, wait, done, expected, failure=6, challenge_request=False, filled=None):
        nonlocal pending, challenge_watermark, challenge_started
        keyboard = control.evaluate("""node => node instanceof HTMLButtonElement ||
            (node instanceof HTMLInputElement && ['button', 'submit'].includes(node.type)) ||
            (node instanceof HTMLAnchorElement && node.hasAttribute('href')) ||
            (node.getAttribute('role') === 'button' && node.tabIndex >= 0)""", timeout=500)
        if not keyboard and not control.evaluate("""node => {
            const box = node.getBoundingClientRect();
            const hit = node.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return box.width > 0 && box.height > 0 && hit && (hit === node || node.contains(hit)) &&
                getComputedStyle(node).pointerEvents !== 'none';
        }""", timeout=500):
            return
        if (stop.is_set() or surface.url != current_url or not microsoft_page(surface.url)
                or classify(surface, client_id, PageState, detect_page) != prompt
                or not control.is_visible() or not control.is_enabled()
                or (filled and filled[0].input_value(timeout=500) != filled[1])):
            return
        if challenge_request:
            waiting("code_inbox_ready")
            try:
                if challenge_watermark is None:
                    challenge_watermark = code_watermark(backup, stop)
                watermark = challenge_watermark
            except Exception as error:
                raise BackupInboxError() from error
            # The owner can cancel or navigate while the read-only IMAP check runs.
            if (stop.is_set() or not watermark or surface.url != current_url
                    or classify(surface, client_id, PageState, detect_page) != prompt
                    or not control.is_visible() or not control.is_enabled()
                    or (filled and filled[0].input_value(timeout=500) != filled[1])):
                return
            if challenge_started is None:
                challenge_started = time.time()
        # A click may have been delivered even if the frame closes before Playwright returns.
        # Observe the outcome before deciding what comes next. Never repeat an uncertain submit.
        # A matching proof choice and its confirmation are one challenge. Some
        # Microsoft flows deliver mail between those screens; do not move the
        # freshness boundary past that already-requested message.
        started = challenge_started if challenge_request else None
        pending = (done, expected, time.monotonic() + TRANSITION_SECONDS, failure, started)
        waiting(wait)
        try:
            # Native button keyboard activation does not wait for animation frames,
            # which Chromium can suspend while its window is minimized.
            if keyboard:
                control.press("Enter", timeout=2000)
            else:
                # A guarded DOM activation also avoids animation-frame waits for
                # non-focusable Microsoft proof-choice rows and associated labels.
                control.evaluate("node => node.click()", timeout=2000)
        except BrowserError:
            pass

    def handoff(wait="owner"):
        nonlocal manual
        if not set_window_visible(page, True):
            return False
        manual = True
        waiting(wait)
        return True

    if stop.is_set():
        return 0
    if show.is_set():
        show.clear()
        if not set_window_visible(page, True):
            return 25
    try:
        response = page.goto(request["url"], wait_until="domcontentloaded", timeout=12000)
        if response and response.status == 429:
            return 22
    except BrowserTimeout:
        if request.get("hasProxy"):
            stage("proxy_error:ERR_TIMED_OUT")
            return 5
        return 4
    ready_until = time.monotonic() + READY_SECONDS

    while not stop.is_set():
        if blocked.is_set():
            return 25
        if page.is_closed():
            page = next((candidate for candidate in reversed(context.pages) if not candidate.is_closed()), None)
            if page is None:
                return 27 if request.get("manualConsent") else (25 if manual else 4)
        if show.is_set():
            show.clear()
            if not set_window_visible(page, True):
                return 25
        try:
            if same_callback(page.url, redirect):
                current = "CALLBACK"
                surface = page
            elif manual:
                page.wait_for_timeout(100)
                continue
            elif microsoft_page(page.url):
                surface = authentication_surface(page)
                current = classify(surface, client_id, PageState, detect_page) if microsoft_page(surface.url) else "UNKNOWN"
            else:
                surface = page
                current = "UNKNOWN"

            if current != prompt:
                prompt = current
                ready_until = time.monotonic() + READY_SECONDS
                if current not in ("CALLBACK", "CONSENT"):
                    stage("page:" + current)
            if current in rejection:
                return rejection[current]
            if current in owner_states:
                if not handoff():
                    return 25
                continue
            if pending:
                done, expected, deadline, failure, started = pending
                if current in expected:
                    stage(done)
                    seen.add(done)
                    pending = None
                    if current == "CODE" and started is not None:
                        challenge = started
                elif time.monotonic() >= deadline:
                    return failure
                else:
                    page.wait_for_timeout(100)
                    continue
            if current == "CALLBACK":
                if not returned and not manual:
                    waiting("returned")
                returned = True
                page.wait_for_timeout(100)
                continue
            if stop.is_set():
                break

            current_url = surface.url
            failure = 6
            if current == "EMAIL" and "email_sent" not in seen:
                waiting("email_ready")
                field = input_control(surface, "input[name='loginfmt'], input[type='email']")
                if field:
                    if field.input_value(timeout=1000) != email_address:
                        field.fill(email_address, timeout=1500)
                    button = named_control(surface, ("Next", "Sign in"))
                    if button and field.input_value(timeout=1000) == email_address:
                        waiting("email")
                        submit(surface, current_url, button, "email_transition", "email_sent",
                               after_password | {"PASSWORD"}, filled=(field, email_address))
            elif current == "PASSWORD" and "password_sent" not in seen:
                password = request.get("password")
                if not password:
                    return 18
                waiting("password_filled" if "password_filled" in seen else "password_ready")
                failure = 11
                field = input_control(surface, "#passwordEntry[type='password'][name='passwd']",
                                      "input[type='password']:not([autocomplete='new-password'])")
                if field:
                    if field.input_value(timeout=1000) != password:
                        waiting("password")
                        try:
                            field.fill(password, timeout=1500)
                        except BrowserError:
                            pass
                        if (field.input_value(timeout=1000) != password and consumer_login(current_url, client_id)
                                and not stop.is_set()):
                            fill_observed_password(field, password, client_id)
                    if field.input_value(timeout=1000) != password:
                        return 12
                    if "password_filled" not in seen:
                        waiting("password_filled")
                        seen.add("password_filled")
                    failure = 13
                    button = named_control(surface, ("Next", "Sign in"))
                    if button:
                        submit(surface, current_url, button, "password_transition", "password_sent",
                               after_password, 14, filled=(field, password))
            elif current == "EMAIL_METHOD_SELECTION" and "method_sent" not in seen:
                if not (backup_email and backup):
                    return 15
                waiting("backup_choice")
                failure = 16
                matches = matching_backup_options(surface, backup_email)
                if len(matches) == 1:
                    submit(surface, current_url, matches[0], "backup_transition", "method_sent",
                           {"EMAIL_VERIFICATION", "CODE"}, 20, challenge_request=True)
            elif current == "EMAIL_VERIFICATION" and "backup_sent" not in seen:
                if not (backup_email and backup):
                    return 15
                waiting("backup_filled" if "backup_filled" in seen else "backup")
                failure = 19
                field = input_control(surface, "#proof-confirmation-email-input, input[name='ProofConfirmation'], #iProofEmail",
                                      "input[type='email'], input[autocomplete='email']")
                if field:
                    if field.input_value(timeout=1000) != backup_email:
                        field.fill(backup_email, timeout=1500)
                    if field.input_value(timeout=1000) == backup_email:
                        if "backup_filled" not in seen:
                            waiting("backup_filled")
                            seen.add("backup_filled")
                        failure = 20
                        button = named_control(surface, ("Send code", "Next"))
                        if button:
                            submit(surface, current_url, button, "backup_transition", "backup_sent", {"CODE"},
                                   20, challenge_request=True, filled=(field, backup_email))
            elif current == "CODE" and "submitted" not in seen:
                if challenge is None:
                    # A resumed session or different proof can already be on a code screen.
                    # Only the owner can confirm a code we did not request in this attempt.
                    if not handoff():
                        return 25
                    continue
                if code_until is None:
                    code_until = time.monotonic() + CODE_WAIT_SECONDS
                if time.monotonic() >= code_until:
                    return 10
                if code_result is None:
                    waiting(code_wait)
                    if lookup is None and time.monotonic() >= next_poll:
                        lookup = queue.Queue(1)

                        def read_code(result):
                            try:
                                diagnostic = {}
                                result.put((find_code(backup, backup_email, email_address, challenge,
                                                      request.get("sharedBackup"), stop, challenge_watermark, diagnostic), False,
                                            diagnostic.get("reason")))
                            except Exception:
                                result.put((None, True, None))

                        threading.Thread(target=read_code, args=(lookup,), daemon=True).start()
                    if lookup is not None and not lookup.empty():
                        code_result, failed, reason = lookup.get_nowait()
                        if failed:
                            return 8
                        lookup = None
                        next_poll = time.monotonic() + CODE_POLL_SECONDS
                        if code_result:
                            ready_until = time.monotonic() + READY_SECONDS
                        else:
                            code_wait = reason or "code"
                            waiting(code_wait)
                    page.wait_for_timeout(100)
                    continue

                waiting("code_ready")
                boxes = [box for box in surface.locator(CODE_SELECTOR).all() if box.is_visible()]
                segments = [box for box in boxes if box.get_attribute("maxlength", timeout=500) == "1"]
                if boxes and all(box.is_enabled() and box.is_editable() for box in boxes):
                    if stop.is_set() or classify(surface, client_id, PageState, detect_page) != "CODE":
                        continue
                    if len(boxes) == len(code_result):
                        pending = ("submitted", later, time.monotonic() + TRANSITION_SECONDS, 26, None)
                        waiting("code_auto")
                        for box, digit in zip(boxes, code_result):
                            if stop.is_set():
                                break
                            if box.input_value(timeout=500):
                                box.fill("", timeout=1500)
                            box.press_sequentially(digit, delay=120, timeout=1500)
                    elif len(boxes) == 1 and not segments:
                        field = boxes[0]
                        # Distinguish the legacy form before filling. It may enable Verify only after input.
                        buttons = named_buttons(surface, ("Verify", "Verify code", "Next", "Continue", "Submit"))
                        button = visible_control(buttons)
                        legacy_field = field.get_attribute("name", timeout=500) == "otc" or field.get_attribute("id", timeout=500) == "iOttText"
                        if legacy_field and button and button.get_attribute("type", timeout=500) == "submit":
                            if field.input_value(timeout=1000) != code_result:
                                field.fill(code_result, timeout=1500)
                            if button.is_enabled() and classify(surface, client_id, PageState, detect_page) == "CODE":
                                submit(surface, current_url, button, "code_explicit", "submitted", later, 26,
                                       filled=(field, code_result))
                        elif not any(control.is_visible() for control in buttons.all()):
                            pending = ("submitted", later, time.monotonic() + TRANSITION_SECONDS, 26, None)
                            waiting("code_auto")
                            field.fill(code_result, timeout=1500)
                    if pending is None and time.monotonic() >= ready_until:
                        if not handoff():
                            return 25
                        continue
                failure = 26
            elif current == "KMSI" and "stay_sent" not in seen:
                waiting("stay_ready")
                button = named_control(surface, ("No",))
                if button:
                    submit(surface, current_url, button, "stay_transition", "stay_sent", {"CONSENT", "CALLBACK"})
            elif current == "REAUTHENTICATION" and "reauth_sent" not in seen:
                waiting("reauth_ready")
                button = named_control(surface, ("Sign in",))
                if button:
                    submit(surface, current_url, button, "reauth_transition", "reauth_sent",
                           {"PASSWORD", "EMAIL"} | (after_password - {"REAUTHENTICATION"}))
            elif current == "CONSENT" and "consent_sent" not in seen:
                if request.get("manualConsent") is True:
                    if not handoff("consent_owner"):
                        return 25
                    continue
                if not is_our_consent(current_url, authorization, request.get("automaticConsent", "read")):
                    if not handoff():
                        return 25
                    continue
                waiting("consent_ready")
                button = ready_controls(surface.locator("button[type='submit'][data-testid='appConsentPrimaryButton']").and_(
                    surface.get_by_role("button", name=re.compile(r"^(?:Accept|Approve)$"))))
                if button:
                    submit(surface, current_url, button, "consent_transition", "consent_sent", {"CALLBACK"})
            if pending is None and time.monotonic() >= ready_until:
                if current == "UNKNOWN":
                    if not microsoft_page(page.url) or not handoff():
                        return 25
                else:
                    return failure
            page.wait_for_timeout(100)
        except BackupInboxError:
            return 8
        except BrowserError:
            if stop.is_set():
                break
            if not page.is_closed() and time.monotonic() >= (pending[2] if pending else ready_until):
                return pending[3] if pending else (25 if manual else 6)
    return 0


def main(lines):
    global _PAGE_CLASSIFIER
    boot = json.loads(next(lines))
    raw_aycd = boot.get("aycdDirectory")
    if isinstance(raw_aycd, str) and raw_aycd.strip():
        aycd = Path(raw_aycd)
        if not (aycd / "habibi" / "automation" / "pages.py").is_file():
            return 2
        sys.path.insert(0, str(aycd))
        try:
            from playwright.sync_api import Error as BrowserError, sync_playwright
            from habibi.automation.pages import CODE_SELECTOR, PageState, authentication_surface, detect_page
            _PAGE_CLASSIFIER = (CODE_SELECTOR, PageState, authentication_surface, detect_page)
        except ImportError:
            return 2
    else:
        try:
            from playwright.sync_api import Error as BrowserError, sync_playwright
        except ImportError:
            return 2
        _PAGE_CLASSIFIER = (_BUILTIN_CODE_SELECTOR, _BuiltinPageState, _builtin_authentication_surface, _builtin_detect_page)

    jobs = queue.Queue()
    commands = {}
    closing = threading.Event()

    def receive():
        try:
            for line in lines:
                request = json.loads(line)
                command = request["command"]
                if command == "close":
                    break
                job_id = request["id"]
                if command == "run":
                    stop, show = threading.Event(), threading.Event()
                    commands[job_id] = (stop, show)
                    jobs.put((request, stop, show))
                elif job_id in commands:
                    stop, show = commands[job_id]
                    if command == "stop":
                        stop.set()
                    elif command == "show":
                        show.set()
        finally:
            closing.set()
            for stop, _ in list(commands.values()):
                stop.set()
            jobs.put(None)

    threading.Thread(target=receive, daemon=True).start()
    with sync_playwright() as playwright:
        try:
            browser = launch_browser(playwright, boot.get("proxy"), boot.get("showWindow") is True)
        except BrowserError:
            return 3
        try:
            context = browser.new_context(accept_downloads=False, service_workers="block")
            redirect = None
            blocked = threading.Event()

            def route_navigation(route):
                request = route.request
                if not request.is_navigation_request():
                    route.continue_()
                    return
                url = request.url
                if redirect is not None and (microsoft_page(url) or same_callback(url, redirect)):
                    route.continue_()
                    return
                try:
                    parent = request.frame.parent_frame
                except BrowserError:
                    parent = None
                # Microsoft can embed a third-party security challenge. Automated input still
                # requires a Microsoft origin, and other top-level destinations stay blocked.
                if redirect is not None and parent is not None and urlsplit(url).scheme == "https":
                    while parent.parent_frame is not None:
                        parent = parent.parent_frame
                    if microsoft_page(parent.url):
                        route.continue_()
                        return
                if redirect is not None and parent is None:
                    blocked.set()
                route.abort()

            context.route("**/*", route_navigation)
            page = context.new_page()
            reused = False
            while not closing.is_set():
                job = jobs.get()
                if job is None or not browser.is_connected():
                    return 0
                request, stop, show = job
                job_id = request["id"]

                def stage(name):
                    print(f"{job_id} {name}", flush=True)

                result = 2
                try:
                    url = request["url"]
                    callback = urlsplit(parse_qs(urlsplit(url).query)["redirect_uri"][0])
                    if microsoft_page(url) and callback.scheme == "http" and callback.hostname == "localhost":
                        redirect = callback
                        blocked.clear()
                        if page.is_closed():
                            page = next((item for item in reversed(context.pages) if not item.is_closed()), None)
                            if page is None:
                                page = context.new_page()
                        page.set_default_timeout(2000)
                        visible = request.get("showWindow") is True or show.is_set()
                        stage("browser_reused" if reused else ("browser_visible" if visible else "browser"))
                        if visible:
                            show.set()
                        else:
                            set_window_visible(page, False)
                        reused = True
                        result = run(page, request, stop, show, stage, blocked)
                except BrowserError as error:
                    if request.get("manualConsent") and (page.is_closed() or not browser.is_connected()):
                        result = 27
                    elif blocked.is_set():
                        result = 25
                    elif boot.get("proxy") and re.search(r"ERR_(?:PROXY_|TUNNEL_|INVALID_AUTH_CREDENTIALS|NO_SUPPORTED_PROXIES|SOCKS_|TIMED_OUT|CONNECTION_)", str(error)):
                        err_match = re.search(r"\b(ERR_[A-Z0-9_]+)\b", str(error))
                        if err_match:
                            stage(f"proxy_error:{err_match.group(1)[:64]}")
                        result = 5
                    else:
                        result = 4
                except Exception:
                    result = 1
                finally:
                    redirect = None
                    commands.pop(job_id, None)
                    for item in context.pages:
                        if not item.is_closed():
                            set_window_visible(item, False)
                    stage(f"done:{result}")
                    del request, job
        finally:
            if browser.is_connected():
                browser.close()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(pipe))
    except Exception:
        raise SystemExit(1) from None
