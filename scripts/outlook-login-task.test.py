"""Offline Windows smoke tests for the actual Python sign-in state machine."""

import importlib.util
import imaplib
import json
import os
import queue
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import urlencode, urlsplit

from playwright.sync_api import sync_playwright

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
AYCD = Path(os.environ.get("HABIBI_AYCD_PATH", Path.home() / "Desktop" / "habibi_aycd-main"))
CHROME = Path(os.environ.get("HABIBI_TEST_CHROME", r"C:\Program Files\Google\Chrome\Application\chrome.exe"))
CALLBACK = "http://localhost:12345/"
AUTH = "https://login.live.com/oauth20_authorize.srf?" + urlencode({
    "client_id": "fixture", "redirect_uri": CALLBACK,
    "scope": "offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read"
})
CONSENT = "https://account.live.com/consent/update?" + urlencode({"ru": AUTH})
REQUEST = {
    "url": AUTH, "email": "alpha@example.test", "password": "fixture-password",
    "backupEmail": "backup@example.test", "backup": {"server": {"host": "imap.example.test", "port": 993, "security": "tls"},
                                                       "email": "backup@example.test", "password": "fixture"}
}
sys.path.insert(0, str(AYCD))
spec = importlib.util.spec_from_file_location("login_task", ROOT / "desktop" / "outlook-login-task.py")
task = importlib.util.module_from_spec(spec)
spec.loader.exec_module(task)


FLOW = """
<body><script>
const callback = CALLBACK_URL;
const consentUrl = CONSENT_URL;
const after = (fn, ms = 360) => setTimeout(fn, ms);
function form(html, handler) {
    document.body.innerHTML = '<form>' + html + '</form>';
    document.querySelector('form').onsubmit = e => { e.preventDefault(); handler(); };
}
function email() {
    form('<input type="email" name="loginfmt" readonly><button disabled>Next</button>', () => {
        record('email clicked'); after(password);
    });
    after(() => { document.querySelector('input').readOnly = false; document.querySelector('button').disabled = false; });
}
function password() {
    form('<input id="passwordEntry" name="passwd" type="password"><button disabled>Next</button>', () => {
        record('password clicked'); after(MODE.includes('choice') ? method : backup);
    });
    after(() => document.querySelector('button').disabled = false);
}
function method() {
    const keyboard = MODE.endsWith('choice-button');
    document.body.innerHTML = '<h1>Almost there</h1>' + (keyboard
      ? '<div role="button" tabindex="0">Email b*****@example.test</div>'
      : '<label>Email b*****@example.test</label>');
    const option = document.querySelector(keyboard ? '[role="button"]' : 'label');
    option.onclick = () => { record('method clicked'); backup(); };
    if (keyboard) option.onkeydown = event => { if (event.key === 'Enter') option.click(); };
}
function backup() {
    form('<h1>Verify your email</h1><input id="proof-confirmation-email-input" type="text"><button disabled>Send code</button>', () => {
        record('backup clicked'); after(code);
    });
    after(() => document.querySelector('button').disabled = false);
}
function finishCode() {
    if (MODE.startsWith('full-minimized')) {
        form('<h1>Stay signed in?</h1><button type="submit">No</button>', () => {
            record('stay clicked'); location.href = consentUrl;
        });
    } else location.href = callback;
}
function consent() {
    form('<h1>Allow Habibi Cart to read your mail</h1><button type="submit" data-testid="appConsentPrimaryButton">Accept</button>', () => {
        record('consent clicked'); location.href = callback;
    });
}
function code() {
    if (['auto', 'segmented', 'segmented-paste', 'segmented-typing', 'single-auto'].includes(MODE) || MODE.startsWith('full-minimized')) {
        const prefix = MODE === 'auto' ? 'codeEntry-' : 'verification-code-';
        const count = MODE === 'single-auto' ? 1 : 6;
        const maxLength = ['segmented-paste', 'segmented-typing', 'single-auto'].includes(MODE) || MODE.startsWith('full-minimized') ? 6 : 1;
        const fields = Array.from({length: count}, (_, i) =>
            '<input id="' + prefix + i + '" type="text" maxlength="' + maxLength + '" inputmode="numeric">').join('');
        const button = MODE === 'single-auto' ? '' : '<button type="submit">Verify</button>';
        form('<h1>Enter your verification code</h1>' + fields + button, () => record('duplicate'));
        if (MODE === 'segmented-typing' || MODE.startsWith('full-minimized')) {
            document.querySelectorAll('input').forEach(field => {
                field.onkeydown = event => { if (/^[0-9]$/.test(event.key)) record('typed digit'); };
            });
        }
        document.querySelector('#' + prefix + (count - 1)).oninput = () => {
            if (MODE === 'segmented-typing' || MODE.startsWith('full-minimized')) record(
                Array.from(document.querySelectorAll('input')).map(field => field.value).join('') === '246810'
                    ? 'correct digits' : 'wrong digits');
            record('auto code'); after(finishCode, 1250);
        };
    } else {
        form('<h1>Enter your verification code</h1><input name="otc"><button type="submit" disabled>Verify</button>', () => {
            record('explicit code');
            after(() => {
                if (MODE === 'reject') document.body.innerHTML = '<h1>Incorrect code</h1>';
                else location.href = callback;
            }, 600);
        });
        document.querySelector('input').oninput = () => after(() => document.querySelector('button').disabled = false);
    }
}
function owner() {
    form('<h1>Help us beat the robots</h1><button>Owner action</button>', () => {
        record('owner clicked'); password(); after(() => location.href = callback, 850);
    });
}
if (location.hostname === 'account.live.com') consent(); else ENTRY();
</script></body>
"""


class ConsentScopes(unittest.TestCase):
    def authorization(self, scopes, client="fixture"):
        return "https://login.live.com/oauth20_authorize.srf?" + urlencode({
            "client_id": client, "redirect_uri": CALLBACK, "scope": " ".join(sorted(scopes))})

    def consent(self, destination):
        return "https://account.live.com/consent/update?" + urlencode({"ru": destination})

    def test_exact_expected_scope_profiles_are_allowed_and_setup_is_explicit(self):
        for mode, scopes in task.OUTLOOK_CONSENT_SCOPES.items():
            with self.subTest(mode=mode):
                auth = self.authorization(scopes)
                self.assertTrue(task.is_our_consent(self.consent(auth), urlsplit(auth), mode))
                extra = self.authorization(scopes | {"https://graph.microsoft.com/Files.ReadWrite.All"})
                self.assertFalse(task.is_our_consent(self.consent(extra), urlsplit(extra), mode))
        setup = self.authorization(task.OUTLOOK_CONSENT_SCOPES["setup"])
        self.assertFalse(task.is_our_consent(self.consent(setup), urlsplit(setup)))
        read = self.authorization(task.OUTLOOK_READ_SCOPES)
        self.assertTrue(task.is_our_consent(self.consent(read), urlsplit(read)))

    def test_foreign_apps_origins_changed_permissions_and_duplicate_parameters_are_rejected(self):
        scopes = task.OUTLOOK_CONSENT_SCOPES["setup"]
        auth = self.authorization(scopes)
        consent = self.consent(auth)
        for changed in [self.consent(self.authorization(scopes, "other-client")),
                        self.consent(self.authorization(scopes | {"https://graph.microsoft.com/Files.ReadWrite.All"})),
                        consent.replace("account.live.com/", "account.live.com.example.test/"),
                        consent.replace("https://", "http://", 1),
                        consent + "&" + urlencode({"ru": auth}),
                        self.consent(auth + "&client_id=other-client"),
                        self.consent(auth + "&scope=Files.ReadWrite.All")]:
            with self.subTest(url=changed):
                self.assertFalse(task.is_our_consent(changed, urlsplit(auth), "setup"))
        for mode in [None, "unknown", {}, True]:
            self.assertFalse(task.is_our_consent(consent, urlsplit(auth), mode))
        self.assertFalse(task.is_our_consent(consent, urlsplit(auth.replace("login.live.com", "example.test")), "setup"))


class SignInScreens(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        cls.browser = cls.playwright.chromium.launch(executable_path=str(CHROME), headless=True, chromium_sandbox=True)
        cls.addClassCleanup(cls.browser.close)

    def run_screen(self, entry, mode="auto", codes=(), on_owner=None, html=None, minimized=False, request=None, watermark_error=None):
        request = request or REQUEST
        browser = task.launch_browser(self.playwright, None, False) if minimized else self.browser
        if minimized:
            self.addCleanup(browser.close)
        context = browser.new_context(service_workers="block")
        self.addCleanup(context.close)
        page = context.new_page()
        page.set_default_timeout(1200)
        events, stages = [], []
        page.expose_function("record", lambda value: events.append(value))
        fixture = html or FLOW.replace("CALLBACK_URL", json.dumps(CALLBACK)).replace(
            "CONSENT_URL", json.dumps("https://account.live.com/consent/update?" + urlencode({"ru": request["url"]}))).replace("MODE", json.dumps(mode)).replace("ENTRY", entry)
        page.route("**/*", lambda route: route.fulfill(
            body="Done" if route.request.url == CALLBACK else fixture, content_type="text/html"))
        stop = threading.Event()
        show = threading.Event()
        blocked = threading.Event()

        def stage(value):
            stages.append(value)
            stage_times.setdefault(value, time.time())
            if minimized:
                self.assertEqual(session.send("Browser.getWindowBounds", {"windowId": window_id})["bounds"]["windowState"], "minimized")
            if value in ("owner", "consent_owner") and on_owner:
                on_owner(page, stop)
            if value == "returned":
                stop.set()

        page.on("framenavigated", lambda frame: stop.set() if frame.url == CALLBACK and any(item in stages for item in ("owner", "consent_owner")) else None)

        def lookup(*args):
            self.assertIn("page:CODE", stages)
            self.assertTrue("backup_sent" in stages or "method_sent" in stages)
            if "method_sent" in stages:
                self.assertLessEqual(args[3], stage_times["method_sent"], "Proof confirmation must not move the freshness cutoff past the proof choice")
            value = next(results, None)
            if isinstance(value, Exception):
                raise value
            return value

        stage_times = {}
        results = iter(codes)
        if minimized:
            self.assertTrue(task.set_window_visible(page, False))
            session = context.new_cdp_session(page)
            self.addCleanup(session.detach)
            window_id = session.send("Browser.getWindowForTarget")["windowId"]
            self.assertEqual(session.send("Browser.getWindowBounds", {"windowId": window_id})["bounds"]["windowState"], "minimized")
        with (patch.object(task, "find_code", side_effect=lookup) as inbox,
              patch.object(task, "code_watermark", return_value={"validity": 1, "next_uid": 10}, side_effect=watermark_error) as watermark,
              patch.object(task, "set_window_visible", return_value=True) as window,
              patch.object(task, "CODE_POLL_SECONDS", 0.15),
              patch.object(task, "READY_SECONDS", 3),
              patch.object(task, "TRANSITION_SECONDS", 4)):
            result = task.run(page, request, stop, show, stage, blocked)
        if minimized:
            self.assertEqual(session.send("Browser.getWindowBounds", {"windowId": window_id})["bounds"]["windowState"], "minimized")
        if "backup clicked" in events:
            self.assertTrue(watermark.called)
            self.assertEqual(watermark.call_count, 1)
            if inbox.called:
                self.assertEqual(inbox.call_args.args[-2], {"validity": 1, "next_uid": 10})
        return result, stages, events, inbox.call_count, window

    def test_delayed_controls_and_slow_auto_submit(self):
        result, stages, events, polls, _ = self.run_screen("email", codes=[None, "246810"])
        self.assertEqual(result, 0)
        self.assertEqual(events, ["email clicked", "password clicked", "backup clicked", "auto code"])
        self.assertEqual(polls, 2)
        for before, after in [("email_transition", "email_sent"), ("password_transition", "password_sent"),
                              ("backup_transition", "backup_sent"), ("code_auto", "submitted")]:
            self.assertLess(stages.index(before), stages.index(after))
        self.assertLess(stages.index("page:PASSWORD"), stages.index("email_sent"))
        self.assertLess(stages.index("page:CODE"), stages.index("backup_sent"))
        self.assertIn("returned", stages)

    def test_failed_freshness_check_does_not_request_or_type_a_code(self):
        result, stages, events, polls, _ = self.run_screen("backup", watermark_error=imaplib.IMAP4.error("fixture"))
        self.assertEqual(result, 8)
        self.assertIn("code_inbox_ready", stages)
        self.assertNotIn("backup clicked", events)
        self.assertEqual(polls, 0)

    def test_sign_in_progresses_while_the_real_browser_stays_minimized(self):
        result, stages, events, _, _ = self.run_screen(
            "email", mode="full-minimized", codes=["246810"], minimized=True,
            on_owner=lambda page, stop: stop.set())
        self.assertEqual(result, 0)
        self.assertEqual(events, ["email clicked", "password clicked", "backup clicked", *(["typed digit"] * 6),
                                  "correct digits", "auto code", "stay clicked", "consent clicked"])
        self.assertIn("returned", stages)
        self.assertIn("stay_sent", stages)
        self.assertIn("consent_sent", stages)
        self.assertNotIn("owner", stages)

    def test_deletion_consent_uses_saved_login_but_waits_for_owner_approval(self):
        request = {**REQUEST, "url": AUTH.replace("Mail.Read", "Mail.ReadWrite"), "manualConsent": True}
        owner_screens = []

        def approve(page, stop):
            owner_screens.append(page.locator("h1").inner_text())
            page.get_by_role("button", name="Accept", exact=True).click()

        result, stages, events, _, _ = self.run_screen("email", mode="full-minimized", codes=["246810"],
                                                       request=request, on_owner=approve)
        self.assertEqual(result, 0)
        self.assertIn("password_sent", stages)
        self.assertIn("submitted", stages)
        self.assertIn("consent_owner", stages)
        self.assertNotIn("consent_sent", stages)
        self.assertEqual(len(owner_screens), 1)
        self.assertEqual(events.count("consent clicked"), 1)

    def test_setup_consent_finishes_automatically_while_minimized(self):
        request = {**REQUEST, "automaticConsent": "setup", "url": AUTH + "%20" +
                   "https%3A%2F%2Fgraph.microsoft.com%2FMail.ReadWrite%20https%3A%2F%2Fgraph.microsoft.com%2FMail.Send"}
        result, stages, events, _, window = self.run_screen("email", mode="full-minimized", codes=["246810"],
                                                           request=request, minimized=True)
        self.assertEqual(result, 0)
        self.assertEqual(events.count("consent clicked"), 1)
        self.assertIn("consent_sent", stages)
        self.assertIn("returned", stages)
        self.assertNotIn("owner", stages)
        self.assertNotIn("consent_owner", stages)
        window.assert_not_called()

    def test_deletion_consent_finishes_automatically_with_an_explicit_mode(self):
        request = {**REQUEST, "url": AUTH.replace("Mail.Read", "Mail.ReadWrite"), "automaticConsent": "deletion"}
        result, stages, events, _, _ = self.run_screen("(() => { location.href = consentUrl; })", request=request)
        self.assertEqual(result, 0)
        self.assertEqual(events.count("consent clicked"), 1)
        self.assertIn("consent_sent", stages)

    def test_unexpected_permissions_open_for_the_owner_without_accepting(self):
        request = {**REQUEST, "automaticConsent": "setup", "url": AUTH + "%20https%3A%2F%2Fgraph.microsoft.com%2FFiles.ReadWrite.All"}
        result, stages, events, _, window = self.run_screen("(() => { location.href = consentUrl; })",
            request=request, on_owner=lambda page, stop: stop.set())
        self.assertEqual(result, 0)
        self.assertIn("owner", stages)
        self.assertNotIn("consent clicked", events)
        self.assertNotIn("consent_sent", stages)
        self.assertTrue(any(call.args[1] is True for call in window.call_args_list))

    def test_minimized_backup_choices_do_not_wait_for_pointer_animation_frames(self):
        for mode in ("full-minimized-choice-button", "full-minimized-choice-label"):
            with self.subTest(mode=mode):
                result, stages, events, _, _ = self.run_screen("email", mode=mode, codes=["246810"], minimized=True)
                self.assertEqual(result, 0)
                self.assertEqual(events.count("method clicked"), 1)
                self.assertEqual(events.count("typed digit"), 6)
                self.assertNotIn("owner", stages)
                self.assertIn("returned", stages)

    def test_closing_deletion_approval_returns_without_clicking_accept(self):
        request = {**REQUEST, "url": AUTH.replace("Mail.Read", "Mail.ReadWrite"), "manualConsent": True}
        result, stages, events, _, _ = self.run_screen("(() => { location.href = consentUrl; })", request=request,
                                                       on_owner=lambda page, stop: page.close())
        self.assertEqual(result, 27)
        self.assertIn("consent_owner", stages)
        self.assertNotIn("consent clicked", events)

    def test_explicit_verification_and_rejected_code(self):
        result, stages, events, _, _ = self.run_screen("backup", mode="explicit", codes=["246810"])
        self.assertEqual((result, events), (0, ["backup clicked", "explicit code"]))
        self.assertLess(stages.index("code_explicit"), stages.index("submitted"))
        result, stages, events, _, _ = self.run_screen("backup", mode="reject", codes=["246810"])
        self.assertEqual((result, events), (21, ["backup clicked", "explicit code"]))
        self.assertNotIn("submitted", stages)

    def test_segmented_code_fields_accept_different_identifiers(self):
        result, stages, events, polls, _ = self.run_screen(
            "backup", mode="segmented", codes=["246810"],
            on_owner=lambda page, stop: stop.set())
        self.assertEqual(result, 0)
        self.assertEqual(events, ["backup clicked", "auto code"])
        self.assertEqual(polls, 1)
        self.assertIn("submitted", stages)
        self.assertNotIn("owner", stages)

    def test_code_fields_support_paste_lengths_and_single_auto_input(self):
        for mode in ("segmented-paste", "single-auto"):
            with self.subTest(mode=mode):
                result, stages, events, polls, _ = self.run_screen(
                    "backup", mode=mode, codes=["246810"],
                    on_owner=lambda page, stop: stop.set())
                self.assertEqual(result, 0)
                self.assertEqual(events, ["backup clicked", "auto code"])
                self.assertEqual(polls, 1)
                self.assertIn("submitted", stages)
                self.assertNotIn("owner", stages)

    def test_segmented_code_types_each_digit_into_its_own_field(self):
        result, stages, events, _, _ = self.run_screen(
            "backup", mode="segmented-typing", codes=["246810"],
            on_owner=lambda page, stop: stop.set())
        self.assertEqual(result, 0)
        self.assertEqual(events, ["backup clicked", *(["typed digit"] * 6), "correct digits", "auto code"])
        self.assertIn("submitted", stages)
        self.assertNotIn("owner", stages)

    def test_backup_failure_missing_code_and_rate_limit(self):
        result, _, _, _, _ = self.run_screen("backup", codes=[imaplib.IMAP4.error("offline")])
        self.assertEqual(result, 8)
        with patch.object(task, "CODE_WAIT_SECONDS", 0.45):
            result, _, _, _, _ = self.run_screen("backup")
        self.assertEqual(result, 10)
        result, _, _, polls, _ = self.run_screen("backup", html="<h1>Too many sign-in attempts</h1>")
        self.assertEqual((result, polls), (22, 0))

    def test_owner_handoff_stops_automation_and_allows_callback_or_cancel(self):
        def take_over(page, stop):
            page.get_by_role("button", name="Owner action").click()

        result, stages, events, polls, window = self.run_screen("owner", on_owner=take_over)
        self.assertEqual((result, events, polls), (0, ["owner clicked"], 0))
        self.assertNotIn("page:PASSWORD", stages)
        self.assertTrue(window.call_args.args[1])
        for html in ("<h1>Reset your password</h1><input type='password' autocomplete='new-password'>",
                     "<h1>Enter your verification code</h1><input name='otc'>"):
            result, stages, events, polls, _ = self.run_screen("owner", html=html,
                                                                 on_owner=lambda page, stop: stop.set())
            self.assertEqual((result, events, polls), (0, [], 0))
            self.assertIn("owner", stages)


class BackupMessages(unittest.TestCase):
    def test_new_code_in_the_request_second_uses_pre_send_uid_not_a_rounded_timestamp(self):
        second = int(time.time())
        since = second + 0.6
        messages = {}

        def item(code, identity="al**a@example.test", received=second):
            timestamp = time.strftime("%d-%b-%Y %H:%M:%S +0000", time.gmtime(received))
            raw = (f"From: {task.CODE_SENDER}\r\nTo: backup@example.test\r\nSubject: Personal Microsoft account security code\r\n\r\n"
                   f"Please use the following security code for your personal Microsoft account {identity}.\r\nSecurity code: {code}\r\n")
            return [(f'1 (INTERNALDATE "{timestamp}")'.encode(), raw.encode())]

        class Inbox:
            validity = 91
            target_unsupported = False
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def login(self, *args): pass
            def select(self, name, readonly=False):
                assert name == "INBOX" and readonly
                return "OK", []
            def response(self, name): return name, [str(self.validity if name == "UIDVALIDITY" else 11).encode()]
            def uid(self, operation, value, *args):
                if operation == "SEARCH":
                    if "TO" in args:
                        assert '"backup@example.test"' in args
                        if self.target_unsupported: return "NO", []
                    return "OK", [b"10", b"11"]
                return "OK", messages[value]

        inbox = Inbox()
        stop = threading.Event()
        with patch.object(task.imaplib, "IMAP4_SSL", return_value=inbox):
            watermark = task.code_watermark(REQUEST["backup"], stop)
            self.assertEqual(watermark, {"validity": 91, "next_uid": 11})
            # The old code and new code have the same INTERNALDATE second.
            messages[b"10"] = item("111111")
            messages[b"11"] = item("222222")
            find = lambda mark=watermark: task.find_code(REQUEST["backup"], REQUEST["backupEmail"], REQUEST["email"],
                                                        since, True, stop, mark)
            self.assertIsNone(find(None))  # Reproduces the former subsecond freshness rejection.
            self.assertEqual(find(), "222222")
            inbox.target_unsupported = True
            self.assertEqual(find(), "222222")
            messages[b"11"] = item("222222", identity="ot**r@example.test")
            self.assertIsNone(find())
            messages[b"11"] = item("222222", identity="****@example.test")
            self.assertIsNone(find())  # Shared addresses need identifiable account evidence.
            messages[b"11"] = item("222222", received=second - 1)
            self.assertIsNone(find())
            inbox.validity = 92
            with self.assertRaises(imaplib.IMAP4.error): find()

    def test_personal_account_wording_matches_masked_identity_in_a_shared_inbox(self):
        match = task.ACCOUNT_MENTION.findall("Please use this security code for your personal Microsoft account al**a@example.test.")
        self.assertEqual(match, ["al**a@example.test."])
        self.assertTrue(task.matches_address(match[0], REQUEST["email"]))
        self.assertFalse(task.matches_address(match[0], "other@example.test"))

    def test_ignores_stale_wrong_recipient_wrong_account_and_ambiguous_codes(self):
        now = int(time.time())
        since = now - 15

        def item(code, received, to="backup@example.test", account="alpha@example.test"):
            timestamp = time.strftime("%d-%b-%Y %H:%M:%S +0000", time.gmtime(received))
            header = f'1 (INTERNALDATE "{timestamp}")'.encode()
            message = (f"From: {task.CODE_SENDER}\r\nTo: {to}\r\n"
                       f"Subject: Verification\r\n\r\nYour verification code is {code}.\r\nFor Microsoft account {account}")
            return [(header, message.encode())]

        messages = {
            b"1": item("111111", since - 1), b"2": item("222222", now - 3, to="other@example.test"),
            b"3": item("333333", now - 2, account="other@example.test"), b"4": item("444444", now - 1)
        }

        class Inbox:
            def __enter__(self): return self
            def __exit__(self, *args): return False
            def login(self, *args): return None
            def select(self, name, readonly=False):
                assert name == "INBOX" and readonly
                return "OK", []
            def uid(self, operation, value, *args):
                if operation == "SEARCH":
                    return "OK", [b" ".join(messages)]
                assert "BODY.PEEK[]" in args[0]
                return "OK", messages[value]

        with patch.object(task.imaplib, "IMAP4_SSL", return_value=Inbox()):
            find = lambda: task.find_code(REQUEST["backup"], REQUEST["backupEmail"], REQUEST["email"], since, True,
                                          threading.Event())
            self.assertEqual(find(), "444444")
            messages[b"5"] = item("555555", now)
            self.assertIsNone(find())


class WorkerProtocol(unittest.TestCase):
    def test_show_and_stop_target_one_attempt_and_retry_keeps_the_context(self):
        commands = queue.Queue()
        commands.put(json.dumps({"aycdDirectory": str(AYCD)}))
        page = Mock()
        page.is_closed.return_value = False
        context = Mock(pages=[page])
        context.new_page.return_value = page
        browser = Mock()
        browser.new_context.return_value = context
        browser.is_connected.return_value = True
        first_active, second_active = threading.Event(), threading.Event()
        dispatched, runs, stages = [], [], []

        def run(job_page, request, stop, show, stage, blocked):
            runs.append((job_page, request["url"]))
            if request["id"] == 1:
                first_active.set()
                dispatched.append(show.wait(2))
                dispatched.append(stop.wait(2))
            else:
                second_active.set()
                dispatched.append(show.wait(0.25))
            return 0

        def send(command, id=None, **details):
            commands.put(json.dumps({"command": command, "id": id, **details}))

        retry_url = AUTH + "&state=fresh"

        def drive():
            send("run", 1, url=AUTH)
            if first_active.wait(3):
                send("show", 1)
                send("stop", 1)
                send("run", 2, url=retry_url)
                if second_active.wait(3):
                    send("show", 1)
            send("close")

        driver = threading.Thread(target=drive, daemon=True)
        with (patch.object(task, "launch_browser", return_value=browser),
              patch.object(task, "set_window_visible", return_value=True),
              patch.object(task, "run", side_effect=run),
              patch.object(task, "print", side_effect=lambda value, **kwargs: stages.append(value), create=True)):
            driver.start()
            self.assertEqual(task.main(iter(commands.get, None)), 0)
        driver.join(timeout=1)
        self.assertEqual(dispatched, [True, True, False])
        self.assertEqual(runs, [(page, AUTH), (page, retry_url)])
        self.assertIn("2 browser_reused", stages)
        browser.new_context.assert_called_once()
        browser.close.assert_called_once()


if __name__ == "__main__":
    unittest.main(verbosity=2)
