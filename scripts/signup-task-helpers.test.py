"""Offline checks for the Outlook signup worker's challenge detection and failure typing.

Run with:  py scripts/signup-task-helpers.test.py

No browser or network is needed: the worker only imports Playwright inside try/except
blocks, so the pure helpers can be exercised with small fake page objects.
"""

import importlib.util
import re
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("signup_task", ROOT / "desktop" / "signup-task.py")
signup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signup)


class FakeBoxElement:
    def __init__(self, box):
        self._box = box

    def bounding_box(self):
        return self._box


class FakeFrame:
    def __init__(self, url, box=None, detached=False, main=False):
        self.url = url
        self._box = box
        self._detached = detached
        self._main = main

    def is_detached(self):
        return self._detached

    def frame_element(self):
        return FakeBoxElement(self._box)

    def locator(self, selector):
        return FakeLocator([])


class FakeLocator:
    def __init__(self, boxes):
        self._boxes = list(boxes)

    def filter(self, **_kwargs):
        return self

    def count(self):
        return len(self._boxes)

    def nth(self, index):
        return FakeBoxElement(self._boxes[index])

    def first(self):
        return FakeBoxElement(self._boxes[0] if self._boxes else None)

    def bounding_box(self):
        return self._boxes[0] if self._boxes else None


class FakePage:
    """Minimal stand-in for a Playwright page used by ``has_challenge_frame``."""

    def __init__(self, frames, iframes=(), prompt=()):
        self.frames = list(frames)
        self.main_frame = self.frames[0]
        self._iframes = FakeLocator(iframes)
        self._prompt = FakeLocator(prompt)

    def locator(self, _selector):
        return self._iframes

    def get_by_text(self, _pattern):
        return self._prompt


SIGNUP_URL = "https://signup.live.com/signup"
CAPTCHA_URL = "https://iframe.arkoselabs.com/fc/assets"
VISIBLE_BOX = {"x": 20, "y": 30, "width": 320, "height": 90}


class ChallengeDetectionTest(unittest.TestCase):
    def test_solved_but_hidden_challenge_iframe_is_not_reported_as_blocking(self):
        """A solved px-captcha leaves a detached/hidden iframe behind; it must not fail the run."""
        page = FakePage([FakeFrame(SIGNUP_URL, main=True), FakeFrame(CAPTCHA_URL, box=None)])
        self.assertFalse(signup.has_challenge_frame(page))

    def test_sizeless_challenge_iframe_is_not_reported_as_blocking(self):
        page = FakePage([
            FakeFrame(SIGNUP_URL, main=True),
            FakeFrame(CAPTCHA_URL, box={"x": 0, "y": 0, "width": 0, "height": 0}),
        ])
        self.assertFalse(signup.has_challenge_frame(page))

    def test_detached_challenge_iframe_is_ignored(self):
        page = FakePage([
            FakeFrame(SIGNUP_URL, main=True),
            FakeFrame(CAPTCHA_URL, box=VISIBLE_BOX, detached=True),
        ])
        self.assertFalse(signup.has_challenge_frame(page))

    def test_visible_challenge_iframe_is_detected(self):
        page = FakePage([
            FakeFrame(SIGNUP_URL, main=True),
            FakeFrame(CAPTCHA_URL, box=VISIBLE_BOX),
        ])
        self.assertTrue(signup.has_challenge_frame(page))

    def test_visible_press_and_hold_prompt_is_detected(self):
        page = FakePage([FakeFrame(SIGNUP_URL, main=True)], prompt=[VISIBLE_BOX])
        self.assertTrue(signup.has_challenge_frame(page))

    def test_onscreen_box_rejects_offscreen_and_tiny_targets(self):
        self.assertTrue(signup._on_screen_box(VISIBLE_BOX))
        self.assertFalse(signup._on_screen_box(None))
        self.assertFalse(signup._on_screen_box({"x": 0, "y": 0, "width": 5, "height": 5}))
        self.assertFalse(signup._on_screen_box({"x": -20000, "y": -20000, "width": 300, "height": 90}))


class FailureClassificationTest(unittest.TestCase):
    def test_captcha_timeout_is_a_captcha_failure(self):
        error = RuntimeError("CAPTCHA verification timed out waiting for manual completion.")
        self.assertEqual(signup.classify_failure(error), "captcha")

    def test_closed_browser_is_terminal(self):
        self.assertEqual(signup.classify_failure(RuntimeError("Browser window was closed.")), "closed")

    def test_existing_account_is_terminal(self):
        self.assertEqual(signup.classify_failure(RuntimeError("This account already exists")), "exists")

    def test_proxy_errors_rotate_the_proxy(self):
        self.assertEqual(signup.classify_failure(RuntimeError("net::ERR_PROXY_CONNECTION_FAILED")), "proxy")

    def test_unverified_verification_code_is_typed(self):
        error = RuntimeError(
            "Outlook verification code was not accepted, so the account was not confirmed."
        )
        self.assertEqual(signup.classify_failure(error), "otp")

    def test_generic_timeout_is_typed(self):
        self.assertEqual(signup.classify_failure(TimeoutError("element timeout")), "timeout")


class RejectionPatternTest(unittest.TestCase):
    def test_backup_email_rejection_is_detected(self):
        self.assertTrue(signup.EMAIL_REJECTED_RE.search("This email address is already in use."))
        self.assertTrue(signup.EMAIL_REJECTED_RE.search("This email is already added to another account"))
        self.assertFalse(signup.EMAIL_REJECTED_RE.search("Enter the characters you see"))

    def test_rejected_code_text_is_detected(self):
        self.assertTrue(signup.CODE_REJECTED_RE.search("That code didn't work. Try again."))
        self.assertTrue(signup.CODE_REJECTED_RE.search("The code is incorrect"))
        self.assertTrue(signup.CODE_REJECTED_RE.search("We couldn't verify this code"))
        self.assertFalse(signup.CODE_REJECTED_RE.search("We sent a code to your inbox"))

    def test_six_digit_codes_match_the_worker_pattern(self):
        self.assertTrue(re.fullmatch(r"\d{6}", "123456"))


class DirectProxyAndTimezoneTest(unittest.TestCase):
    def test_parse_proxy_treats_direct_and_localhost_placeholders_as_none(self):
        for value in ("", "   ", "Direct", "Direct (no proxy)", "localhost", "none", "no proxy"):
            self.assertIsNone(signup.parse_proxy(value), f"Expected None for {value!r}")

    def test_parse_proxy_parses_authenticated_and_plain_proxies(self):
        self.assertEqual(
            signup.parse_proxy("192.0.2.10:8080:user:pass:word"),
            {"server": "http://192.0.2.10:8080", "username": "user", "password": "pass:word"},
        )
        self.assertEqual(
            signup.parse_proxy("socks5://192.0.2.11:1080"),
            {"server": "socks5://192.0.2.11:1080"},
        )

    def test_detect_local_iana_timezone_returns_non_empty_zone(self):
        tz = signup._detect_local_iana_timezone()
        self.assertIsInstance(tz, str)
        self.assertTrue(len(tz) >= 3)


class TargetHelperTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        t_spec = importlib.util.spec_from_file_location("target_signup_task", ROOT / "desktop" / "target-signup-task.py")
        cls.target = importlib.util.module_from_spec(t_spec)
        t_spec.loader.exec_module(cls.target)

    def test_target_rate_limit_and_waiting_room_classify_as_proxy(self):
        self.assertEqual(
            self.target.classify_failure(RuntimeError("Target soft block: 429 Too Many Requests")),
            "proxy",
        )
        self.assertEqual(
            self.target.classify_failure(RuntimeError("Target soft block: Sorry for the wait")),
            "proxy",
        )
        self.assertEqual(
            self.target.classify_failure(RuntimeError("Target soft block: It's a little busier than we expected")),
            "proxy",
        )
        self.assertTrue(self.target.TARGET_SOFT_BLOCK_RE.search("429 Too Many Requests"))
        self.assertTrue(self.target.TARGET_SOFT_BLOCK_RE.search("Sorry for the wait"))

    def test_target_email_step_stall_is_reported_as_a_soft_block(self):
        """Regression: the stall message said "possible soft block" but still classified as unknown."""
        self.assertEqual(
            self.target.classify_failure(
                RuntimeError("Target soft block (Step 4/8): email step did not advance after clicking Continue.")
            ),
            "proxy",
        )

    def test_target_429_pattern_requires_a_standalone_number(self):
        """The bare 429 token used to match unrelated numbers such as timings or ports."""
        self.assertTrue(self.target.PROXY_FAILURE_RE.search("Target API [429] https://gsp.target.com/x"))
        self.assertTrue(self.target.PROXY_FAILURE_RE.search("HTTP 429 returned"))
        self.assertFalse(self.target.PROXY_FAILURE_RE.search("waited 1429ms for the button"))
        self.assertFalse(self.target.PROXY_FAILURE_RE.search("locator #item-4290 not found"))


class FakeTargetLocator:
    """Selector-aware stand-in for a Playwright locator used by the Target helpers."""

    def __init__(self, count=0, text=""):
        self._count = count
        self._text = text

    def filter(self, **_kwargs):
        return self

    def count(self):
        return self._count

    def inner_text(self, timeout=800):
        return self._text

    @property
    def first(self):
        return self


class FakeCookieContext:
    def __init__(self, cookies=None):
        self._cookies = list(cookies or [])

    def cookies(self):
        return self._cookies


class FakeTargetPage:
    def __init__(self, url, username=0, account_link="", account_link_visible=0, sign_in=0, closed=False, cookies=None):
        self.url = url
        self._username = username
        self._account_link = account_link
        self._account_link_visible = account_link_visible
        self._sign_in = sign_in
        self._closed = closed
        self.context = FakeCookieContext(cookies)

    def locator(self, selector):
        if selector == "#username":
            return FakeTargetLocator(self._username)
        if selector == '[data-test="@web/AccountLink"]':
            return FakeTargetLocator(self._account_link_visible, self._account_link)
        if selector == '[data-test="accountNav-signIn"]':
            return FakeTargetLocator(self._sign_in)
        return FakeTargetLocator(0)

    def is_closed(self):
        return self._closed


def load_target_worker():
    spec = importlib.util.spec_from_file_location("target_signup_worker", ROOT / "desktop" / "target-signup-task.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TargetPageShapeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.target = load_target_worker()

    def test_login_surface_detection(self):
        self.assertTrue(self.target.is_target_login_surface(FakeTargetPage("https://www.target.com/login?pref=a")))
        self.assertTrue(self.target.is_target_login_surface(FakeTargetPage("https://login.target.com/x")))
        self.assertTrue(self.target.is_target_login_surface(FakeTargetPage("https://www.target.com/", username=1)))
        # Regression: a gsp error page is not a login form and must trigger the re-open path.
        self.assertFalse(
            self.target.is_target_login_surface(
                FakeTargetPage("https://gsp.target.com/gsp/authentications/v1/auth_codes")
            )
        )
        self.assertFalse(self.target.is_target_login_surface(FakeTargetPage("https://www.target.com/")))

    def test_bare_homepage_detection(self):
        self.assertTrue(self.target.is_bare_target_homepage(FakeTargetPage("https://www.target.com/")))
        self.assertTrue(self.target.is_bare_target_homepage(FakeTargetPage("https://www.target.com")))
        self.assertTrue(self.target.is_bare_target_homepage(FakeTargetPage("https://www.target.com/?pref=a")))
        self.assertFalse(self.target.is_bare_target_homepage(FakeTargetPage("https://www.target.com/p/-/A-123")))
        self.assertFalse(self.target.is_bare_target_homepage(FakeTargetPage("https://www.target.com/login")))
        self.assertFalse(self.target.is_bare_target_homepage(FakeTargetPage("https://gsp.target.com/x")))

    def test_signed_in_evidence_reads_the_header_account_link(self):
        signed_in = self.target.target_signed_in_evidence(
            FakeTargetPage("https://www.target.com/", account_link="Hi, Deborah", account_link_visible=1),
            "Deborah",
        )
        self.assertTrue(signed_in["signed_in"])
        self.assertIn("Hi, Deborah", signed_in["evidence"])

        signed_out = self.target.target_signed_in_evidence(
            FakeTargetPage("https://www.target.com/", account_link="Account", account_link_visible=1, sign_in=1),
            "Deborah",
        )
        self.assertFalse(signed_out["signed_in"])
        self.assertIn("signInButton=True", signed_out["evidence"])

    def test_signed_in_evidence_never_raises_on_a_broken_page(self):
        result = self.target.target_signed_in_evidence(object(), "Deborah")
        self.assertFalse(result["signed_in"])
        self.assertIn("signed_in", result)


class TargetAuthWatchTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.target = load_target_worker()

    def _watch(self, now=1000.0):
        clock = {"now": now}
        return self.target.TargetAuthWatch(clock=lambda: clock["now"]), clock

    def test_429_from_the_auth_host_is_a_blocking_failure(self):
        watch, _ = self._watch()
        watch.note(status=429, url="https://gsp.target.com/gsp/authentications/v1/auth_codes?x=1")
        reason = watch.blocking(since=0)
        self.assertIsNotNone(reason)
        self.assertIn("429", reason)
        self.assertIn("auth_codes", reason)

    def test_503_is_blocking_even_without_a_body(self):
        watch, _ = self._watch()
        watch.note(status=503, url="https://www.target.com/login")
        self.assertIsNotNone(watch.blocking(since=0))

    def test_2xx_response_with_an_error_body_is_blocking(self):
        """This is the shape behind 'Something went wrong on our end'."""
        watch, _ = self._watch()
        watch.note(
            status=200,
            url="https://gsp.target.com/gsp/authentications/v1/user_session",
            body='{"error":"invalid_request","message":"Something went wrong on our end."}',
        )
        reason = watch.blocking(since=0)
        self.assertIsNotNone(reason)
        self.assertIn("Something went wrong", reason)

    def test_healthy_2xx_response_is_not_blocking(self):
        watch, _ = self._watch()
        watch.note(status=200, url="https://gsp.target.com/x/auth_codes", body='{"access_token":"abc"}')
        self.assertIsNone(watch.blocking(since=0))

    def test_normal_auth_noise_is_ignored(self):
        watch, _ = self._watch()
        watch.note(status=401, url="https://gsp.target.com/x/user_session", body='{"error":"unauthorized"}')
        watch.note(status=404, url="https://gsp.target.com/x/nothing")
        self.assertIsNone(watch.blocking(since=0))

    def test_non_auth_urls_are_never_tracked(self):
        watch, _ = self._watch()
        watch.note(status=429, url="https://analytics.example.test/collect")
        self.assertIsNone(watch.blocking(since=0))
        self.assertFalse(self.target.TargetAuthWatch.should_track("https://analytics.example.test/collect"))
        self.assertTrue(
            self.target.TargetAuthWatch.should_track("https://gsp.target.com/gsp/authentications/v1/auth_codes")
        )

    def test_html_2xx_login_page_is_not_treated_as_a_block(self):
        """The login document can embed an 'error' key in its state blob; only JSON payloads count."""
        watch, _ = self._watch()
        watch.note(
            status=200,
            url="https://www.target.com/login",
            body='<html><script>window.__STATE__={"error":"none"}</script></html>',
        )
        self.assertIsNone(watch.blocking(since=0))

    def test_consume_makes_a_block_fail_only_one_step(self):
        watch, _ = self._watch()
        watch.note(status=429, url="https://gsp.target.com/x/auth_codes")
        self.assertIsNotNone(watch.blocking(since=0))
        watch.consume()
        self.assertIsNone(watch.blocking(since=0))

    def test_responses_older_than_the_step_are_ignored(self):
        watch, clock = self._watch(now=1000.0)
        watch.note(status=429, url="https://gsp.target.com/x/auth_codes")
        self.assertIsNone(watch.blocking(since=1000.5))
        clock["now"] = 1002.0
        watch.note(status=429, url="https://gsp.target.com/x/auth_codes")
        self.assertIsNotNone(watch.blocking(since=1000.5))

    def test_grace_window_delays_the_failure(self):
        """A block inside the grace window is ignored; one that lands after it fails the step."""
        watch, clock = self._watch(now=1000.0)
        watch.note(status=429, url="https://gsp.target.com/x/auth_codes")
        self.assertIsNone(watch.blocking(since=1000.0, grace_sec=1.5))
        clock["now"] = 1001.6
        watch.note(status=429, url="https://gsp.target.com/x/auth_codes")
        self.assertIsNotNone(watch.blocking(since=1000.0, grace_sec=1.5))

    def test_body_read_failures_are_reported_not_hidden(self):
        watch, _ = self._watch()
        watch.note(status=429, url="https://gsp.target.com/x/auth_codes", body="", body_error="Error")
        reason = watch.blocking(since=0)
        self.assertIsNotNone(reason)
        self.assertIn("body unavailable", reason)

    def test_summary_and_counts_describe_the_last_response(self):
        watch, _ = self._watch()
        self.assertEqual(watch.summary(), "no auth responses recorded")
        watch.note(status=200, url="https://gsp.target.com/x/auth_codes")
        watch.note(status=429, url="https://gsp.target.com/x/auth_codes")
        self.assertIn("429", watch.summary())
        self.assertEqual(watch.counts(), {"200": 1, "429": 1})

    def test_history_is_capped(self):
        watch = self.target.TargetAuthWatch(max_events=3)
        for status in (200, 201, 202, 429):
            watch.note(status=status, url="https://gsp.target.com/x/auth_codes")
        self.assertEqual(watch.counts(), {"201": 1, "202": 1, "429": 1})

    def test_new_email_preauth_response_is_not_a_block(self):
        """Regression: a brand-new email gets 400 `_ERR_USER_DOES_NOT_EXIST`, which is normal."""
        watch, _ = self._watch()
        watch.note(
            status=400,
            url="https://gsp.target.com/gsp/authentications/v1/passwordless_preauthentications",
            body='{"errors":[{"errorKey":"_ERR_USER_DOES_NOT_EXIST","errorMessage":'
                 '"Account not found. Double-check your email or mobile number and try again.",'
                 '"reason":"_ERR_USER_DOES_NOT_EXIST"}]}',
        )
        self.assertIsNone(watch.blocking(since=0))
        self.assertTrue(self.target.AUTH_BENIGN_ERROR_RE.search("_ERR_USER_DOES_NOT_EXIST"))

    def test_auth_denied_is_still_a_block(self):
        watch, _ = self._watch()
        watch.note(
            status=401,
            url="https://gsp.target.com/gsp/authentications/v2/accounts",
            body='{"errorCode":"T83072242","errorKey":"_ERR_AUTH_DENIED",'
                 '"errorMessage":"Error Code T83072242. Sorry, something went wrong."}',
        )
        reason = watch.blocking(since=0)
        self.assertIsNotNone(reason)
        self.assertIn("_ERR_AUTH_DENIED", reason)

    def test_denial_on_the_create_account_endpoint_blocks_immediately(self):
        watch, _ = self._watch()
        watch.note(status=401, url="https://gsp.target.com/gsp/authentications/v2/accounts",
                   body='{"errorKey":"_ERR_AUTH_DENIED"}')
        self.assertIsNotNone(watch.blocking(since=0))

    def test_denial_on_username_validation_blocks_immediately(self):
        watch, _ = self._watch()
        watch.note(status=401, url="https://gsp.target.com/gsp/authentications/v1/username_validations",
                   body='{"errorKey":"_ERR_AUTH_DENIED"}')
        self.assertIsNotNone(watch.blocking(since=0))

    def test_single_preauth_denial_is_tolerated(self):
        """A run was observed where preauth denied once and the SPA re-requested it successfully."""
        watch, _ = self._watch()
        watch.note(status=401,
                   url="https://gsp.target.com/gsp/authentications/v1/passwordless_preauthentications",
                   body='{"errorKey":"_ERR_AUTH_DENIED"}')
        self.assertIsNone(watch.blocking(since=0))

    def test_preauth_denial_followed_by_a_recovery_is_not_a_block(self):
        watch, clock = self._watch(now=1000.0)
        watch.note(status=401,
                   url="https://gsp.target.com/gsp/authentications/v1/passwordless_preauthentications",
                   body='{"errorKey":"_ERR_AUTH_DENIED"}')
        clock["now"] = 1016.0
        watch.note(status=400,
                   url="https://gsp.target.com/gsp/authentications/v1/passwordless_preauthentications",
                   body='{"errors":[{"reason":"_ERR_USER_DOES_NOT_EXIST"}]}')
        self.assertIsNone(watch.blocking(since=1000.0))

    def test_repeated_preauth_denials_do_block(self):
        watch, clock = self._watch(now=1000.0)
        for offset in (0.0, 3.0):
            clock["now"] = 1000.0 + offset
            watch.note(status=401,
                       url="https://gsp.target.com/gsp/authentications/v1/passwordless_preauthentications",
                       body='{"errorKey":"_ERR_AUTH_DENIED"}')
        self.assertIsNotNone(watch.blocking(since=1000.0))


class TargetAuthDeniedClassificationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.target = load_target_worker()

    def test_fraud_denial_is_not_classified_as_a_proxy_problem(self):
        denied = RuntimeError(
            'Target soft block (Step 5/8 (After Create Account)): HTTP 401 '
            'https://gsp.target.com/gsp/authentications/v2/accounts: '
            '{"errorCode":"T83072242","errorKey":"_ERR_AUTH_DENIED"}'
        )
        self.assertEqual(self.target.classify_failure(denied), "auth_denied")

    def test_error_code_only_body_is_also_a_denial(self):
        error = RuntimeError("Error Code T83072242. Sorry, something went wrong.")
        self.assertEqual(self.target.classify_failure(error), "auth_denied")

    def test_account_not_found_is_not_a_denial(self):
        error = RuntimeError('Target soft block: {"reason":"_ERR_USER_DOES_NOT_EXIST"}')
        self.assertNotEqual(self.target.classify_failure(error), "auth_denied")

    def test_a_plain_rate_limit_stays_a_proxy_failure(self):
        error = RuntimeError("Target soft block (Step 4/8): HTTP 429 https://gsp.target.com/x/auth_codes")
        self.assertEqual(self.target.classify_failure(error), "proxy")


class ConsoleAndPxStateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.target = load_target_worker()

    def _message(self, text, args=None):
        class Arg:
            def __init__(self, value):
                self._value = value

            def json_value(self):
                return self._value

        class Message:
            def __init__(self, text_value, arg_values):
                self.text = text_value
                self.args = [Arg(value) for value in (arg_values or [])]

        return Message(text, args)

    def test_object_console_text_resolves_the_arguments(self):
        text = self.target.console_message_text(self._message("object", [{"blocked": "https://client.px-cloud.net/x"}]))
        self.assertIn("client.px-cloud.net", text)

    def test_plain_console_text_passes_through(self):
        self.assertIn("Cookie", self.target.console_message_text(self._message('Cookie "x" rejected')))

    def test_empty_console_message_is_ignored(self):
        self.assertEqual(self.target.console_message_text(self._message("")), "")

    def test_object_only_console_entries_are_dropped(self):
        """These were one worthless '[console_error] object' line per run before the filter."""
        for value in ("object", "[object Object]", "undefined", "null", "   "):
            self.assertTrue(self.target.is_useless_console_text(value), value)
        self.assertFalse(self.target.is_useless_console_text("Cookie rejected"))
        self.assertFalse(self.target.is_useless_console_text("Content-Security-Policy: blocked"))
        # An object whose arguments resolve to real text is NOT useless.
        resolved = self.target.console_message_text(
            self._message("object", [{"blocked": "https://client.px-cloud.net/x"}])
        )
        self.assertFalse(self.target.is_useless_console_text(resolved))

    def test_px_fingerprint_reports_length_and_prefix(self):
        page = FakeTargetPage("https://www.target.com/", cookies=[{"name": "_px3", "value": "abcdef123456"}])
        fingerprint = self.target.px_cookie_fingerprint(page)
        self.assertIn("len12", fingerprint)
        self.assertIn("abcdef12", fingerprint)

    def test_px_fingerprint_when_absent(self):
        page = FakeTargetPage("https://www.target.com/", cookies=[{"name": "other", "value": "1"}])
        self.assertEqual(self.target.px_cookie_fingerprint(page), "_px3:absent")


class CaptchaManualHandoffTest(unittest.TestCase):
    def _make_stub_page(self):
        class StubMouse:
            def move(self, *_args, **_kwargs):
                pass

        class StubPage:
            def __init__(self):
                self.mouse = StubMouse()
                self.wait_calls = 0

            def wait_for_timeout(self, _ms):
                self.wait_calls += 1

        return StubPage()

    def _make_window_ctrl(self):
        class StubWindowCtrl:
            def __init__(self):
                self.is_hidden = True
                self.reveal_calls = 0

            def reveal(self):
                self.reveal_calls += 1
                self.is_hidden = False

        return StubWindowCtrl()

    def test_automated_attempts_stay_hidden_when_third_attempt_clears(self):
        """Regression: attempt 2 used to reveal the browser and emit captcha_manual while auto-attempts 3 & 4 still ran."""
        from unittest import mock

        page = self._make_stub_page()
        window_ctrl = self._make_window_ctrl()
        events = []
        hold_count = {"n": 0}

        def fake_hold(_page, _x, _y):
            hold_count["n"] += 1
            return (hold_count["n"] == 3, 2.5)

        with mock.patch.object(signup, "has_challenge_frame", side_effect=lambda _p: hold_count["n"] < 3), \
             mock.patch.object(signup, "find_challenge_button_box", return_value=VISIBLE_BOX), \
             mock.patch.object(signup, "_hold_challenge_button", side_effect=fake_hold), \
             mock.patch.object(signup, "report_status", side_effect=lambda stage, msg: events.append((stage, msg))), \
             mock.patch.object(signup.time, "sleep", return_value=None):
            result = signup.solve_captcha_interactively(page, window_ctrl=window_ctrl, max_wait_seconds=60)

        self.assertTrue(result)
        self.assertEqual(hold_count["n"], 3)
        self.assertEqual(window_ctrl.reveal_calls, 0)
        self.assertTrue(window_ctrl.is_hidden)
        self.assertNotIn("captcha_manual", [stage for stage, _ in events])

    def test_manual_handoff_only_reveals_after_all_automated_attempts_finish(self):
        from unittest import mock

        page = self._make_stub_page()
        window_ctrl = self._make_window_ctrl()
        timeline = []
        state = {"cleared": False}

        def fake_hold(_page, _x, _y):
            self.assertEqual(window_ctrl.reveal_calls, 0, "Browser must stay hidden during automated hold attempts")
            timeline.append("auto_hold")
            return (False, 2.0)

        orig_reveal = window_ctrl.reveal

        def tracked_reveal():
            timeline.append("reveal")
            orig_reveal()

        window_ctrl.reveal = tracked_reveal

        def fake_wait(_ms):
            # Simulate user completing the challenge on the first manual poll tick after reveal.
            if window_ctrl.reveal_calls > 0:
                state["cleared"] = True

        page.wait_for_timeout = fake_wait

        with mock.patch.object(signup, "has_challenge_frame", side_effect=lambda _p: not state["cleared"]), \
             mock.patch.object(signup, "find_challenge_button_box", return_value=VISIBLE_BOX), \
             mock.patch.object(signup, "_hold_challenge_button", side_effect=fake_hold), \
             mock.patch.object(signup, "report_status", side_effect=lambda stage, _m: timeline.append(f"status:{stage}")), \
             mock.patch.object(signup.time, "sleep", return_value=None):
            result = signup.solve_captcha_interactively(page, window_ctrl=window_ctrl, max_wait_seconds=60)

        self.assertTrue(result)
        self.assertEqual(window_ctrl.reveal_calls, 1)
        self.assertEqual(timeline.count("auto_hold"), 4)
        reveal_idx = timeline.index("reveal")
        manual_idx = timeline.index("status:captcha_manual")
        last_hold_idx = max(i for i, item in enumerate(timeline) if item == "auto_hold")
        self.assertGreater(reveal_idx, last_hold_idx)
        self.assertGreater(manual_idx, last_hold_idx)
        self.assertEqual(timeline.count("status:captcha_manual"), 1)


class RiotCaptchaDetectionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        r_spec = importlib.util.spec_from_file_location("riot_signup_task", ROOT / "desktop" / "riot-signup-task.py")
        cls.riot = importlib.util.module_from_spec(r_spec)
        r_spec.loader.exec_module(cls.riot)

    def _make_riot_page(self, *, main_elements=(), frames=()):
        class StubEl:
            def __init__(self, on_screen=False, src=""):
                self._on_screen = on_screen
                self._src = src

            def evaluate(self, _script, _arg=None):
                return self._on_screen

            def get_attribute(self, name):
                return self._src if name == "src" else ""

        class StubLocator:
            def __init__(self, items):
                self._items = list(items)

            def filter(self, **_kwargs):
                return self

            def count(self):
                return len(self._items)

            def nth(self, idx):
                return self._items[idx]

        class StubFrame:
            def __init__(self, url, host_on_screen=False, inner_matches=0, detached=False, main=False):
                self.url = url
                self._host = StubEl(on_screen=host_on_screen, src=url)
                self._inner_matches = inner_matches
                self._detached = detached
                self._main = main

            def is_detached(self):
                return self._detached

            def frame_element(self):
                return self._host

            def locator(self, _selector):
                return StubLocator([object()] * self._inner_matches)

        class StubPage:
            def __init__(self):
                self._main_frame = StubFrame("https://authenticate.riotgames.com/?method=riot_identity_signup", main=True)
                self.main_frame = self._main_frame
                self.frames = [self._main_frame] + [
                    StubFrame(**f) for f in frames
                ]
                self._main_elements = [StubEl(**el) for el in main_elements]

            def is_closed(self):
                return False

            def locator(self, _selector):
                return StubLocator(self._main_elements)

        return StubPage()

    def test_premounted_hidden_hcaptcha_iframe_with_inner_canvas_is_not_visible(self):
        """Regression: Riot pre-mounts hCaptcha's challenge iframe off-screen at y=-9999 with visibility:hidden,
        yet Playwright's inner frame.locator(...).filter(visible=True) saw its inner canvas and falsely revealed the browser."""
        page = self._make_riot_page(
            main_elements=[],
            frames=[
                {
                    "url": "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge&id=1",
                    "host_on_screen": False,
                    "inner_matches": 1,
                },
                {
                    "url": "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox-invisible&id=1",
                    "host_on_screen": True,
                    "inner_matches": 1,
                },
            ],
        )
        self.assertFalse(self.riot.is_riot_captcha_visible(page))

    def test_active_on_screen_hcaptcha_challenge_is_detected(self):
        page = self._make_riot_page(
            main_elements=[
                {
                    "src": "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge&id=1",
                    "on_screen": True,
                }
            ],
            frames=[],
        )
        self.assertTrue(self.riot.is_riot_captcha_visible(page))

    def test_invisible_checkbox_iframe_is_ignored_even_if_reported_on_screen(self):
        page = self._make_riot_page(
            main_elements=[
                {
                    "src": "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox-invisible&id=1",
                    "on_screen": True,
                }
            ],
            frames=[],
        )
        self.assertFalse(self.riot.is_riot_captcha_visible(page))

    def test_on_screen_frame_with_inner_verify_canvas_is_detected(self):
        page = self._make_riot_page(
            main_elements=[],
            frames=[
                {
                    "url": "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge&id=1",
                    "host_on_screen": True,
                    "inner_matches": 1,
                }
            ],
        )
        self.assertTrue(self.riot.is_riot_captcha_visible(page))


class ConcurrencyIsolationTest(unittest.TestCase):
    @staticmethod
    def _load_worker(filename: str, mod_name: str):
        worker_spec = importlib.util.spec_from_file_location(mod_name, ROOT / "desktop" / filename)
        mod = importlib.util.module_from_spec(worker_spec)
        worker_spec.loader.exec_module(mod)
        return mod

    @staticmethod
    def _build_raw_email(sender: str, to_addr: str, subject: str, body: str) -> bytes:
        from email.utils import format_datetime
        from datetime import datetime, timezone
        date_str = format_datetime(datetime.now(timezone.utc))
        raw = (
            f"From: {sender}\r\n"
            f"To: {to_addr}\r\n"
            f"Date: {date_str}\r\n"
            f"Subject: {subject}\r\n"
            f"Content-Type: text/plain; charset=utf-8\r\n"
            f"\r\n"
            f"{body}\r\n"
        )
        return raw.encode("utf-8")

    def test_all_six_imap_workers_filter_by_recipient_and_use_readonly_body_peek(self):
        """Slot 1 and Slot 2 sharing one catch-all IMAP inbox never steal each other's OTP or mark messages Seen."""
        workers = [
            ("signup-task.py", "w_outlook", "fetch_verification_code_from_imap", "Microsoft <account-security-noreply@accountprotection.microsoft.com>", "Microsoft account security code", lambda m, cfg, rec: m.fetch_verification_code_from_imap(cfg, target_recipient=rec)),
            ("target-signup-task.py", "w_target", "fetch_code_from_imap", "Target <no-reply@target.com>", "Your Target verification code", lambda m, cfg, rec: m.fetch_code_from_imap(cfg, since_ms=0, target_recipient=rec)),
            ("walmart-signup-task.py", "w_walmart", "fetch_walmart_code_from_imap", "Walmart <help@walmart.com>", "Walmart verification code", lambda m, cfg, rec: m.fetch_walmart_code_from_imap(cfg, since_ms=0, target_recipient=rec)),
            ("topps-signup-task.py", "w_topps", "fetch_from_imap", "Topps <no-reply@topps.com>", "Topps verification code", lambda m, cfg, rec: m.fetch_from_imap(cfg, "code", since_ms=0, target_recipient=rec)),
            ("pbandai-signup-task.py", "w_pbandai", "fetch_email_otp_from_imap", "Premium Bandai <no-reply@p-bandai.com>", "Premium Bandai verification code", lambda m, cfg, rec: m.fetch_email_otp_from_imap(cfg, since_ms=0, target_recipient=rec)),
            ("riot-signup-task.py", "w_riot", "fetch_from_imap", "Riot Games <noreply@mail.accounts.riotgames.com>", "Riot Games verification code", lambda m, cfg, rec: m.fetch_from_imap(cfg, since_ms=0, target_recipient=rec)),
        ]
        for filename, mod_name, _fn_name, sender, subject, invoker in workers:
            with self.subTest(worker=filename):
                mod = self._load_worker(filename, mod_name)
                msg_slot1 = self._build_raw_email(sender, "slot1@catchall.test", subject, "Your verification code is 111222.")
                msg_slot2 = self._build_raw_email(sender, "slot2@catchall.test", subject, "Your verification code is 333444.")
                calls = {"select_readonly": [], "fetch_parts": [], "store_called": False}

                class FakeIMAP:
                    def __init__(self, *_a, **_kw):
                        pass

                    def login(self, *_a):
                        return "OK", [b"Logged in"]

                    def select(self, _mailbox="INBOX", readonly=False):
                        calls["select_readonly"].append(readonly)
                        return "OK", [b"2"]

                    def search(self, *_a):
                        return "OK", [b"1 2"]

                    def fetch(self, msg_id, parts):
                        calls["fetch_parts"].append(parts)
                        payload = msg_slot1 if msg_id == b"1" else msg_slot2
                        return "OK", [(b"1 (BODY[] {100})", payload)]

                    def store(self, *_a):
                        calls["store_called"] = True
                        return "OK", []

                    def logout(self):
                        return "BYE", []

                orig_imap = mod.imaplib.IMAP4_SSL
                mod.imaplib.IMAP4_SSL = FakeIMAP
                try:
                    cfg = {"email": "catchall@catchall.test", "password": "pw", "server": "imap.test", "port": 993}
                    code1 = invoker(mod, cfg, "slot1@catchall.test")
                    code2 = invoker(mod, cfg, "slot2@catchall.test")
                finally:
                    mod.imaplib.IMAP4_SSL = orig_imap

                self.assertEqual(code1, "111222")
                self.assertEqual(code2, "333444")
                self.assertTrue(all(calls["select_readonly"]), f"{filename} must open INBOX readonly=True")
                self.assertTrue(all("BODY.PEEK[]" in p for p in calls["fetch_parts"]), f"{filename} must fetch with BODY.PEEK[]")
                self.assertFalse(calls["store_called"], f"{filename} must never mutate \\Seen flags")

    def test_walmart_profile_dirs_do_not_collide_on_shared_40_char_prefix(self):
        import tempfile
        walmart = self._load_worker("walmart-signup-task.py", "w_walmart_prof")
        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"runtimeDir": tmp, "profileMode": "per-account"}
            e1 = "very_long_shared_account_prefix_for_testing_0001_a@example.com"
            e2 = "very_long_shared_account_prefix_for_testing_0001_b@example.com"
            d1 = walmart.resolve_profile_dir(cfg, e1)
            d2 = walmart.resolve_profile_dir(cfg, e2)
            self.assertNotEqual(d1, d2, "Emails sharing a 40+ char prefix must hash to distinct profile dirs")
            self.assertEqual(d1, walmart.resolve_profile_dir(cfg, e1.upper()), "Same email must resolve deterministically")

    def test_walmart_stale_lock_cleanup_preserves_live_pid_and_clears_dead_pid(self):
        import os
        import tempfile
        walmart = self._load_worker("walmart-signup-task.py", "w_walmart_lock")
        with tempfile.TemporaryDirectory() as tmp:
            pdir = Path(tmp)
            live_lock = pdir / "SingletonLock"
            live_lock.write_text(f"host-{os.getpid()}", encoding="utf-8")
            walmart._clear_stale_profile_locks(pdir)
            self.assertTrue(live_lock.exists(), "Live PID SingletonLock must never be deleted")

            live_lock.write_text("host-99999999", encoding="utf-8")
            walmart._clear_stale_profile_locks(pdir)
            self.assertFalse(live_lock.exists(), "Dead PID SingletonLock should be cleaned up")

    def test_slot_reveal_positions_and_diag_tokens_are_distinct(self):
        self.assertNotEqual(signup.reveal_position(0), signup.reveal_position(1))
        self.assertEqual(signup.sanitize_diag_token("task/123:abc!"), "task123abc")


class OutlookPersistentProfileTest(unittest.TestCase):
    """The Outlook worker must present ONE stable machine per account, not a new PC per retry.

    Microsoft's risk engine refused every signup while each attempt launched with neither a seed
    nor a profile directory (invisible_core.resolve_session_seed draws a fresh seed in that case),
    so each try arrived as a brand-new device with a cold cookie jar.
    """

    def test_outlook_profile_identity_stays_on_one_machine_across_retries(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"runtimeDir": tmp, "profileMode": "per-account"}
            email = "Retry.Same@outlook.com"
            first_dir, first_seed = signup.resolve_profile_identity(cfg, email, 1)
            second_dir, second_seed = signup.resolve_profile_identity(cfg, email, 2)
            self.assertEqual(first_dir, second_dir, "A retry must return to the same profile directory")
            self.assertEqual(first_seed, second_seed, "A retry must keep the same fingerprint seed")
            self.assertEqual(first_seed, signup._seed_for(email))
            self.assertTrue(0 < first_seed < 2**31, "seed must fit int31 (hw_seed)")

            other_dir, other_seed = signup.resolve_profile_identity(cfg, "other@outlook.com", 1)
            self.assertNotEqual(other_dir, first_dir, "Two accounts must not share a profile")
            self.assertNotEqual(other_seed, first_seed, "Two accounts must not share a machine")

    def test_outlook_profile_identity_defers_to_the_seed_the_profile_already_records(self):
        import json
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"runtimeDir": tmp, "profileMode": "per-account"}
            profile_dir, seed = signup.resolve_profile_identity(cfg, "recorded@outlook.com", 1)
            (profile_dir / signup.PROFILE_SEED_FILE).write_text(json.dumps({"seed": seed}), encoding="utf-8")
            # invisible_core REFUSES an explicit seed that differs from the profile's record, so the
            # worker must hand over no seed at all and let the recorded machine win.
            again_dir, again_seed = signup.resolve_profile_identity(cfg, "recorded@outlook.com", 2)
            self.assertEqual(again_dir, profile_dir)
            self.assertIsNone(again_seed)

    def test_outlook_new_accounts_start_from_the_warm_shared_profile(self):
        import json
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "outlook-recordings" / "profiles" / "msa-shared"
            root.mkdir(parents=True)
            (root / "cookies.sqlite").write_bytes(b"warm")
            # The warm profile's own machine must NOT be inherited: per-account seeds otherwise all
            # collapse onto one fingerprint, which is exactly the pattern a risk engine clusters on.
            (root / signup.PROFILE_SEED_FILE).write_text(json.dumps({"seed": 4242}), encoding="utf-8")
            cfg = {"runtimeDir": tmp, "profileMode": "per-account"}
            profile_dir, seed = signup.resolve_profile_identity(cfg, "fresh@outlook.com", 1)
            self.assertTrue((profile_dir / "cookies.sqlite").exists(), "warm state must be copied in")
            self.assertFalse((profile_dir / signup.PROFILE_SEED_FILE).exists(), "shared seed must not be copied")
            self.assertEqual(seed, signup._seed_for("fresh@outlook.com"))

    def test_outlook_per_attempt_mode_gives_every_try_its_own_machine(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"runtimeDir": tmp, "profileMode": "per-attempt"}
            email = "attempts@outlook.com"
            dir1, seed1 = signup.resolve_profile_identity(cfg, email, 1)
            dir2, seed2 = signup.resolve_profile_identity(cfg, email, 2)
            self.assertNotEqual(dir1, dir2)
            self.assertNotEqual(seed1, seed2)
            self.assertEqual(seed1, signup._seed_for(f"{email}#1"))

    def test_outlook_recordings_dir_follows_runtime_dir(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(signup._get_recordings_dir({"runtimeDir": tmp}), (Path(tmp) / "outlook-recordings").resolve())

    def test_outlook_profile_slug_survives_long_shared_prefixes_and_is_case_insensitive(self):
        e1 = "very_long_shared_account_prefix_for_testing_0001_a@outlook.com"
        e2 = "very_long_shared_account_prefix_for_testing_0001_b@outlook.com"
        self.assertNotEqual(signup._profile_slug_for_email(e1), signup._profile_slug_for_email(e2))
        self.assertEqual(
            signup._profile_slug_for_email("Same.Address@Outlook.com"),
            signup._profile_slug_for_email("same.address@outlook.com"),
        )


    def test_outlook_launcher_receives_the_seed_and_profile_dir(self):
        import tempfile

        captured = {}

        class FakeInvisiblePlaywright:
            def __init__(self, **kwargs):
                captured.update(kwargs)

            def __enter__(self):
                return "context"

            def __exit__(self, *_exc):
                return None

        original = signup.InvisiblePlaywright
        signup.InvisiblePlaywright = FakeInvisiblePlaywright
        try:
            with tempfile.TemporaryDirectory() as tmp:
                profile_dir = Path(tmp) / "profile"
                profile_dir.mkdir()
                (profile_dir / "parent.lock").write_text("stale", encoding="utf-8")
                _mgr, context = signup._enter_invisible(None, True, profile_dir=profile_dir, seed=1234)
                self.assertEqual(context, "context")
                self.assertEqual(captured["seed"], 1234)
                self.assertEqual(captured["profile_dir"], str(profile_dir))
                self.assertEqual(captured["extra_prefs"], signup.BROWSER_EXTRA_PREFS)
                self.assertFalse((profile_dir / "parent.lock").exists(), "stale profile locks must be cleared first")

                captured.clear()
                signup._enter_invisible(None, True)
                self.assertIsNone(captured["seed"], "no seed must mean 'let the engine draw one', as before")
                self.assertIsNone(captured["profile_dir"])
        finally:
            signup.InvisiblePlaywright = original


class StealthEnvironmentTest(unittest.TestCase):
    """Every signup must arrive as the same coherent 1080p Firefox with no automation flag,
    and must never inherit a previous run's cookies, cache or history."""

    def test_screen_pin_locks_a_1080p_desktop(self):
        self.assertEqual(
            signup.SIGNUP_SCREEN_PIN,
            {"screen.width": 1920, "screen.height": 1080, "screen.dpr": 1},
        )
        self.assertEqual(signup.SIGNUP_VIEWPORT, {"width": 1920, "height": 1080})

    def test_fresh_screen_pin_returns_a_known_option(self):
        for _ in range(20):
            self.assertIn(signup._fresh_screen_pin(), signup.SCREEN_PIN_OPTIONS)

    def test_launcher_receives_the_screen_pin(self):
        captured = {}

        class FakeInvisiblePlaywright:
            def __init__(self, **kwargs):
                captured.update(kwargs)

            def __enter__(self):
                return "context"

            def __exit__(self, *_exc):
                return None

        original = signup.InvisiblePlaywright
        signup.InvisiblePlaywright = FakeInvisiblePlaywright
        try:
            signup._enter_invisible(None, True, seed=1234)
            self.assertEqual(captured["pin"], signup.SIGNUP_SCREEN_PIN)
            self.assertEqual(captured["seed"], 1234)
            self.assertEqual(captured["locale"], "en-US", "locale is the one source of language")
            self.assertIs(captured["preload_newtab"], False, "no about:newtab preload process")
            self.assertNotIn("show_cursor", captured, "keep native cursor overlay enabled like Target")
            self.assertNotIn("viewport", captured, "the screen pin and a viewport must not both be set")

            captured.clear()
            custom = {"screen.width": 1366, "screen.height": 768, "screen.dpr": 1}
            signup._enter_invisible(None, True, pin=custom)
            self.assertEqual(captured["pin"], custom)
        finally:
            signup.InvisiblePlaywright = original

    def test_open_isolated_context_creates_a_fresh_context_and_installs_no_script(self):
        class FakeContext:
            def __init__(self):
                self.scripts = []

            def add_init_script(self, script):
                self.scripts.append(script)

        class FakeBrowser:
            def __init__(self):
                self.kwargs = None
                self.contexts = []

            def new_context(self, **kwargs):
                self.kwargs = kwargs
                context = FakeContext()
                self.contexts.append(context)
                return context

        browser = FakeBrowser()
        context = signup.open_isolated_context(
            browser, user_agent="Mozilla/5.0 test", viewport={"width": 1920, "height": 1080}
        )
        self.assertEqual(len(browser.contexts), 1, "a fresh context must be created per run")
        self.assertEqual(browser.kwargs["user_agent"], "Mozilla/5.0 test")
        self.assertEqual(browser.kwargs["viewport"], {"width": 1920, "height": 1080})
        # The engine's patched build reports navigator.webdriver === false through the native
        # accessor; a JS `get: () => false` would replace it with a script-defined tell, so the
        # stealth path must install nothing at all.
        self.assertEqual(context.scripts, [], "the stealth path must not install any init script")

    def test_open_isolated_context_reuses_a_persistent_context_without_patching_it(self):
        class FakeContext:
            def __init__(self):
                self.scripts = []

            def add_init_script(self, script):
                self.scripts.append(script)

        context = FakeContext()
        returned = signup.open_isolated_context(context)
        self.assertIs(returned, context)
        self.assertEqual(context.scripts, [])

    def test_only_the_stock_fallback_installs_a_webdriver_mask(self):
        class FakeContext:
            def __init__(self):
                self.scripts = []

            def add_init_script(self, script):
                self.scripts.append(script)

        context = FakeContext()
        signup.open_isolated_context(context, init_script=signup.STOCK_FALLBACK_INIT_SCRIPT)
        self.assertEqual(len(context.scripts), 1, "the fallback keeps a mask so a dev run completes")
        self.assertIn("get: () => false", context.scripts[0])

    def test_strict_isolation_is_the_default_and_uses_a_fresh_machine_per_attempt(self):
        email = "Isolated@outlook.com"
        for cfg in ({}, {"sessionIsolation": "strict"}):
            first_dir, first_seed = signup.resolve_session_identity(cfg, email, 1)
            second_dir, second_seed = signup.resolve_session_identity(cfg, email, 2)
            self.assertIsNone(first_dir, "strict mode must not use an on-disk profile")
            self.assertIsNone(second_dir)
            self.assertIsNotNone(first_seed)
            self.assertIsNotNone(second_seed)
            self.assertNotEqual(first_seed, second_seed, "every attempt is a brand-new machine")
            self.assertTrue(0 < first_seed < 2**31, "seed must fit int31 (hw_seed)")
            self.assertTrue(0 < second_seed < 2**31, "seed must fit int31 (hw_seed)")

    def test_persistent_isolation_still_delegates_to_the_warm_profile(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"runtimeDir": tmp, "sessionIsolation": "persistent", "profileMode": "per-account"}
            profile_dir, seed = signup.resolve_session_identity(cfg, "warm@outlook.com", 1)
            self.assertEqual(profile_dir, signup.resolve_profile_dir(cfg, "warm@outlook.com", 1))
            self.assertEqual(seed, signup._seed_for("warm@outlook.com"))

    def test_firefox_user_agent_is_a_modern_desktop_ua(self):
        ua = signup.firefox_user_agent(None)
        self.assertRegex(
            ua,
            r"^Mozilla/5\.0 \(Windows NT 10\.0; Win64; x64; rv:\d+\.\d+\) Gecko/20100101 Firefox/\d+\.\d+$",
        )
        if signup.HAS_INVISIBLE and signup.ENGINE_FIREFOX_UA:
            self.assertEqual(ua, signup.ENGINE_FIREFOX_UA, "UA must match the engine that runs")

    def test_fallback_user_agent_tracks_the_real_browser_build(self):
        class FakeBrowser:
            version = "144.0.2"

        self.assertEqual(
            signup.firefox_user_agent(FakeBrowser(), prefer_engine=False),
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0",
        )

    def test_verify_stealth_environment_reports_and_accepts_a_masked_browser(self):
        statuses = []

        class FakePage:
            def evaluate(self, _script):
                return {
                    "webdriver": False,
                    "ua": "Mozilla/5.0 test",
                    "iw": 1920,
                    "ih": 947,
                    "sw": 1920,
                    "sh": 1080,
                    "dpr": 1,
                }

        original = signup.report_status
        signup.report_status = lambda stage, message: statuses.append((stage, message))
        try:
            info = signup.verify_stealth_environment(FakePage())
        finally:
            signup.report_status = original

        self.assertIs(info["webdriver"], False)
        self.assertEqual(statuses[0][0], "stealth")
        self.assertIn("webdriver=False", statuses[0][1])
        self.assertIn("screen=1920x1080", statuses[0][1])

    def test_verify_stealth_environment_rejects_a_visible_automation_flag(self):
        class FakePage:
            def evaluate(self, _script):
                return {"webdriver": True, "ua": "x", "iw": 1, "ih": 1, "sw": 1, "sh": 1, "dpr": 1}

        original = signup.report_status
        signup.report_status = lambda *_args: None
        try:
            with self.assertRaises(RuntimeError):
                signup.verify_stealth_environment(FakePage())
        finally:
            signup.report_status = original




class BirthdayOptionScanTest(unittest.TestCase):
    """The birthday step must read the open popup once and match it in Python.

    The old scan fanned out ~50 driver round-trips per dropdown and turned a passing 16s step into
    a 46-48s one whenever the first pass missed. These checks pin the replacement: one snapshot,
    pure matching, and the same answers the old cascade produced.
    """

    MONTHS = [
        {"index": i, "text": name, "value": str(i + 1), "visible": True}
        for i, name in enumerate(
            ["January", "February", "March", "April", "May", "June", "July", "August",
             "September", "October", "November", "December"]
        )
    ]

    def test_snapshot_returns_scope_and_options_in_one_call(self):
        calls = []

        class FakeControl:
            def evaluate(self, script):
                calls.append(script)
                return {
                    "scope": "popup",
                    "options": [
                        {"index": 0, "text": "June", "value": "6", "visible": True},
                        {"index": 1, "text": " July ", "value": "7", "visible": False},
                    ],
                }

        scope, options = signup.birthday_option_snapshot(FakeControl())
        self.assertEqual(len(calls), 1, "the whole popup is read in a single evaluate")
        self.assertEqual(scope, "popup")
        self.assertEqual([option["text"] for option in options], ["June", " July "])
        self.assertFalse(options[1]["visible"])

    def test_snapshot_survives_a_control_that_cannot_be_evaluated(self):
        class BrokenControl:
            def evaluate(self, _script):
                raise RuntimeError("page closed")

        self.assertEqual(signup.birthday_option_snapshot(BrokenControl()), ("document", []))

    def test_match_prefers_the_exact_text_and_the_value(self):
        self.assertEqual(signup.match_birthday_option(self.MONTHS, "June", 6)["index"], 5)
        self.assertEqual(signup.match_birthday_option(self.MONTHS, "junio", 6)["index"], 5)

        # A localized popup with no English text still matches on the numeric value.
        localized = [
            {"index": 0, "text": "Mai", "value": "5", "visible": True},
            {"index": 1, "text": "Juni", "value": "6", "visible": True},
        ]
        self.assertEqual(signup.match_birthday_option(localized, "June", 6)["index"], 1)
        self.assertEqual(signup.match_birthday_option(localized, "June", 6, aliases=("juni",))["index"], 1)

    def test_match_handles_decorated_rows_and_the_placeholder_offset(self):
        decorated = [
            {"index": 0, "text": "3 - March", "value": "", "visible": True},
            {"index": 1, "text": "April (4)", "value": "", "visible": True},
        ]
        self.assertEqual(signup.match_birthday_option(decorated, "March", 3)["index"], 0)
        self.assertEqual(signup.match_birthday_option(decorated, "April", 4)["index"], 1)

        days = [{"index": 0, "text": "Select day", "value": "", "visible": True}] + [
            {"index": n, "text": str(n), "value": str(n), "visible": True} for n in range(1, 32)
        ]
        self.assertEqual(len(days), 32)
        # "15" matches its own text; an unknown label falls back to the ordinal slot.
        self.assertEqual(signup.match_birthday_option(days, "15", 15)["index"], 15)
        self.assertEqual(signup.match_birthday_option(days, "", 15)["index"], 15)

    def test_match_returns_none_when_nothing_can_be_identified(self):
        self.assertIsNone(signup.match_birthday_option([], "June", 6))
        self.assertIsNone(
            signup.match_birthday_option(
                [{"index": 0, "text": "Alpha", "value": "a", "visible": True}], "June", None
            )
        )

    def test_selection_landed_reads_the_displayed_value(self):
        class FakeControl:
            def __init__(self, shown):
                self._shown = shown

            def input_value(self):
                if self._shown is None:
                    raise RuntimeError("not an input")
                return self._shown

            def get_attribute(self, _name):
                return None

            def text_content(self):
                return None

        option = {"text": "June", "value": "6"}
        self.assertTrue(signup.birthday_selection_landed(FakeControl("June"), option))
        self.assertFalse(signup.birthday_selection_landed(FakeControl("Select month"), option))
        self.assertFalse(signup.birthday_selection_landed(FakeControl(None), option))
        # Fluent UI month comboboxes expose value="12" while option data-value is empty.
        self.assertTrue(
            signup.birthday_selection_landed(
                FakeControl("12"),
                {"text": "December", "value": ""},
                numeric_value=12,
                aliases=("December", "dec"),
            )
        )
        # Single-digit months/days must not match two-digit numbers ("1" != "12", "5" != "15").
        self.assertFalse(
            signup.birthday_selection_landed(
                FakeControl("12"),
                {"text": "January", "value": "1"},
                numeric_value=1,
                aliases=("January", "jan"),
            )
        )
        self.assertFalse(
            signup.birthday_selection_landed(
                FakeControl("15"),
                {"text": "5", "value": "5"},
                numeric_value=5,
            )
        )
        self.assertTrue(
            signup.birthday_selection_landed(
                FakeControl("05"),
                {"text": "5", "value": ""},
                numeric_value=5,
            )
        )


class StealthGeoAndTimingTest(unittest.TestCase):
    """Language, clock and exit IP have to agree; a slow step has to say so in the log."""

    def test_a_us_locale_on_a_european_clock_is_reported(self):
        warning = signup.locale_timezone_warning(["en-US", "en"], "Europe/Amsterdam")
        self.assertIsNotNone(warning)
        self.assertIn("Europe/Amsterdam", warning)
        for tz in ("America/New_York", "America/Los_Angeles", "Pacific/Honolulu"):
            self.assertIsNone(signup.locale_timezone_warning(["en-US", "en"], tz), tz)
        self.assertIsNone(signup.locale_timezone_warning(["en-GB"], "Europe/London"))
        self.assertIsNone(signup.locale_timezone_warning(["en-US"], None))
        self.assertIsNone(signup.locale_timezone_warning([], "Europe/Amsterdam"))

    def test_stealth_geo_line_carries_the_exit_ip_next_to_the_clock(self):
        statuses = []
        original = signup.report_status
        signup.report_status = lambda stage, message: statuses.append((stage, message))
        try:
            signup.report_stealth_geo(
                "107.158.63.34",
                {"tz": "Europe/Amsterdam", "langs": ["en-US", "en"], "platform": "Win32"},
            )
        finally:
            signup.report_status = original

        stages = [stage for stage, _ in statuses]
        self.assertEqual(stages, ["stealth_geo", "stealth_geo_warn"])
        self.assertIn("exit=107.158.63.34", statuses[0][1])
        self.assertIn("tz=Europe/Amsterdam", statuses[0][1])
        self.assertIn("langs=en-US,en", statuses[0][1])

    def test_verify_stealth_environment_reports_tz_languages_and_avail_height(self):
        statuses = []

        class FakePage:
            def evaluate(self, _script):
                return {
                    "webdriver": False,
                    "ua": "Mozilla/5.0 test",
                    "iw": 1920,
                    "ih": 947,
                    "sw": 1920,
                    "sh": 1080,
                    "aw": 1920,
                    "ah": 1032,
                    "ow": 1936,
                    "oh": 1048,
                    "sx": -8,
                    "sy": -8,
                    "dpr": 1,
                    "tz": "America/New_York",
                    "langs": ["en-US", "en"],
                    "platform": "Win32",
                    "cores": 8,
                    "gl": "Google Inc. / ANGLE (NVIDIA)",
                }

        original = signup.report_status
        signup.report_status = lambda stage, message: statuses.append((stage, message))
        try:
            signup.verify_stealth_environment(FakePage())
        finally:
            signup.report_status = original

        line = statuses[0][1]
        for fragment in (
            "webdriver=False",
            "screen=1920x1080",
            "avail=1920x1032",
            "outer=1936x1048",
            "tz=America/New_York",
            "langs=en-US,en",
            "platform=Win32",
            "gl=Google Inc. / ANGLE (NVIDIA)",
        ):
            self.assertIn(fragment, line)

    def test_stage_timer_logs_the_elapsed_time_on_success_and_on_failure(self):
        statuses = []
        original = signup.report_status
        signup.report_status = lambda stage, message: statuses.append((stage, message))
        try:
            with signup.stage_timer("birthday_fill", "(June 15 1995)"):
                pass
            with self.assertRaises(RuntimeError):
                with signup.stage_timer("name_fill"):
                    raise RuntimeError("boom")
        finally:
            signup.report_status = original

        self.assertEqual([stage for stage, _ in statuses], ["timing", "timing"])
        self.assertIn("stage=birthday_fill", statuses[0][1])
        self.assertIn("elapsed=", statuses[0][1])
        self.assertIn("RuntimeError", statuses[1][1], "a failed step still reports its duration")

    def test_session_isolation_mode_mirrors_the_queue_policy(self):
        for cfg in ({}, None, {"sessionIsolation": "strict"}, {"sessionIsolation": "STRICT"}):
            self.assertEqual(signup.session_isolation_mode(cfg), "strict")
        for cfg in (
            {"sessionIsolation": "persistent"},
            {"sessionIsolation": "profile"},
            {"sessionIsolation": "legacy"},
        ):
            self.assertEqual(signup.session_isolation_mode(cfg), "persistent")


class ExitRegionPreconditionTest(unittest.TestCase):
    """A US signup on a non-US clock must be refused before Microsoft is contacted.

    The clock is not a new lookup: invisible_core derives the session timezone from the egress
    IP, so the value the probe reads IS the exit country as Microsoft will see it.
    """

    def test_only_us_zones_pass(self):
        for tz in (
            "America/New_York",
            "America/Chicago",
            "America/Denver",
            "America/Los_Angeles",
            "America/Phoenix",
            "America/Anchorage",
            "Pacific/Honolulu",
            "US/Eastern",
            "US/Pacific",
        ):
            self.assertTrue(signup.is_us_timezone(tz), tz)
        for tz in (
            "America/Sao_Paulo",
            "America/Mexico_City",
            "America/Toronto",
            "America/Argentina/Buenos_Aires",
            "Europe/London",
            "Europe/Amsterdam",
            "Asia/Tokyo",
            "UTC",
            "",
            None,
        ):
            self.assertFalse(signup.is_us_timezone(tz), tz)

    def test_a_south_american_clock_is_reported(self):
        # The old `startswith("america/")` test accepted every zone below, so this warning never
        # fired for the exit that matters most: a US profile on a Brazilian clock.
        for tz in ("America/Sao_Paulo", "America/Toronto", "America/Mexico_City"):
            warning = signup.locale_timezone_warning(["en-US", "en"], tz)
            self.assertIsNotNone(warning, tz)
            self.assertIn(tz, warning)

    def test_a_non_us_clock_raises_before_any_navigation(self):
        with self.assertRaises(signup.ExitRegionError) as raised:
            signup.enforce_us_exit(
                {"tz": "America/Sao_Paulo", "langs": ["en-US", "en"]}, "177.54.144.9"
            )
        message = str(raised.exception)
        self.assertIn("America/Sao_Paulo", message)
        self.assertIn("177.54.144.9", message)

    def test_a_us_clock_or_an_unreadable_probe_passes(self):
        self.assertTrue(signup.enforce_us_exit({"tz": "America/Denver"}, "8.8.8.8"))
        # A failed probe is not a new failure mode: verify_stealth_environment already hard-fails
        # on the tells it can read.
        self.assertTrue(signup.enforce_us_exit({"tz": None}, "8.8.8.8"))
        self.assertTrue(signup.enforce_us_exit(None, None))

    def test_the_override_is_explicit_and_logged(self):
        statuses = []
        original = signup.report_status
        signup.report_status = lambda stage, message: statuses.append((stage, message))
        try:
            self.assertTrue(
                signup.enforce_us_exit({"tz": "Europe/Amsterdam"}, "1.2.3.4", allow_non_us=True)
            )
        finally:
            signup.report_status = original
        self.assertEqual(statuses[0][0], "stealth_geo_override")
        self.assertIn("Europe/Amsterdam", statuses[0][1])

    def test_classify_failure_reports_exit_region_not_proxy(self):
        error = signup.ExitRegionError(
            "Exit is not a US exit: tz=America/Sao_Paulo (exit=177.54.144.9) under locale en-US. "
            "Rotate the proxy instead."
        )
        # The message says "proxy", so the text regexes would have filed this as a `proxy`
        # failure and paused the queue; the type check has to win.
        self.assertEqual(signup.classify_failure(error), "exit_region")

    def test_locale_prefs_are_left_to_the_engine(self):
        for pref in ("intl.accept_languages", "intl.locale.requested"):
            self.assertNotIn(
                pref,
                signup.BROWSER_EXTRA_PREFS,
                f"{pref} would override the locale= the engine derives everything from",
            )
        self.assertIs(signup.BROWSER_EXTRA_PREFS["javascript.use_us_english_locale"], True)

    def test_the_runtime_label_names_the_engine_build(self):
        label = signup.stealth_runtime_label()
        self.assertTrue(label)
        if signup.HAS_INVISIBLE:
            self.assertIn("wrapper", label)
            self.assertIn("core", label)


class PhaseBWorkerDiagnosticsAndNavTest(unittest.TestCase):
    def test_riot_create_account_retries_when_first_click_stays_on_signin(self):
        riot_spec = importlib.util.spec_from_file_location("riot_nav_test", ROOT / "desktop" / "riot-signup-task.py")
        riot = importlib.util.module_from_spec(riot_spec)
        riot_spec.loader.exec_module(riot)

        state = {"clicks": 0, "on_email": False, "statuses": []}

        class FakeLocator:
            def __init__(self, kind):
                self._kind = kind

            def filter(self, **_kw):
                return self

            @property
            def first(self):
                return self

            def count(self):
                if self._kind == "email":
                    return 1 if state["on_email"] else 0
                if self._kind == "create":
                    return 0 if state["on_email"] else 1
                return 0

            def wait_for(self, **_kw):
                return None

            def scroll_into_view_if_needed(self):
                return None

            def click(self, **_kw):
                state["clicks"] += 1
                # First click is dropped by an unhydrated SPA; second click transitions to email.
                if state["clicks"] >= 2:
                    state["on_email"] = True

        class FakePage:
            def is_closed(self):
                return False

            def locator(self, selector):
                if "riot-signup-email" in selector:
                    return FakeLocator("email")
                if "CREATE ACCOUNT" in selector:
                    return FakeLocator("create")
                return FakeLocator("none")

            def wait_for_load_state(self, *_a, **_kw):
                return None

            def wait_for_timeout(self, _ms):
                return None

        orig_status = riot.report_status
        orig_human = riot.human_move_and_click
        orig_cookie = riot.dismiss_cookie_banner
        orig_captcha = riot.is_riot_captcha_visible
        riot.report_status = lambda st, msg: state["statuses"].append((st, msg))
        riot.human_move_and_click = lambda _p, loc: loc.click()
        riot.dismiss_cookie_banner = lambda _p: False
        riot.is_riot_captcha_visible = lambda _p: False
        try:
            ok = riot.open_riot_create_account(FakePage(), max_attempts=3, wait_after_click_sec=0.05)
        finally:
            riot.report_status = orig_status
            riot.human_move_and_click = orig_human
            riot.dismiss_cookie_banner = orig_cookie
            riot.is_riot_captcha_visible = orig_captcha

        self.assertTrue(ok)
        self.assertEqual(state["clicks"], 2)
        self.assertTrue(any(st == "create_account_retry" for st, _ in state["statuses"]))

    def test_outlook_capture_failure_artifacts_supports_browser_contexts_and_prefers_signup_tab(self):
        import tempfile

        emitted = []

        class FakePage:
            def __init__(self, url, title, text):
                self.url = url
                self._title = title
                self._text = text
                self.shot_paths = []

            def is_closed(self):
                return False

            def title(self):
                return self._title

            def inner_text(self, _sel):
                return self._text

            def evaluate(self, _expr):
                return {"sx": -16000, "sy": -16000, "ow": 1280, "oh": 800, "vis": "visible"}

            def screenshot(self, path, full_page=False):
                Path(path).write_bytes(b"\x89PNG\r\n\x1a\n")
                self.shot_paths.append(path)

        landing_page = FakePage("https://www.microsoft.com/en-us/microsoft-365/outlook/log-in", "Outlook", "Landing")
        signup_page = FakePage(
            "https://signup.live.com/signup?uaid=secret",
            "Create account",
            "Account creation has been blocked. We have detected unusual activity.",
        )

        class FakeContext:
            pages = [landing_page, signup_page]

        class FakeBrowser:
            # Mirrors InvisiblePlaywright.__enter__() which returns a Browser (has .contexts, NOT .pages).
            contexts = [FakeContext()]

        orig_diag = signup.DIAG_DIR
        orig_status = signup.report_status
        with tempfile.TemporaryDirectory() as tmp:
            signup.DIAG_DIR = Path(tmp)
            signup.report_status = lambda st, msg: emitted.append((st, msg))
            try:
                out_path = signup.capture_failure_artifacts(FakeBrowser(), "outlook", task_id="task-abc-123")
            finally:
                signup.DIAG_DIR = orig_diag
                signup.report_status = orig_status

            self.assertIsNotNone(out_path)
            self.assertTrue(Path(out_path).exists())
            self.assertEqual(len(signup_page.shot_paths), 1)
            self.assertEqual(len(landing_page.shot_paths), 0)
            self.assertEqual(len(emitted), 1)
            stage, msg = emitted[0]
            self.assertEqual(stage, "diag")
            self.assertIn("https://signup.live.com/signup?uaid=%3Credacted%3E", msg)
            self.assertIn("screen=(-16000,-16000)", msg)
            self.assertIn("Account creation has been blocked", msg)


class FakeApiResponse:
    def __init__(self, ok, payload=None):
        self.ok = ok
        self._payload = payload

    def json(self):
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


class FakeRequestChannel:
    def __init__(self, response=None, raises=False):
        self._response = response
        self._raises = raises
        self.calls = []

    def get(self, url, timeout=None):
        self.calls.append((url, timeout))
        if self._raises:
            raise RuntimeError("net::ERR_TUNNEL_CONNECTION_FAILED")
        return self._response


class FakeContextWithRequest:
    def __init__(self, request):
        self.request = request


class OutlookExitCheckTest(unittest.TestCase):
    """The exit-IP check must not put a foreign origin into the session's page history."""

    def test_exit_ip_reads_the_request_channel_without_a_navigation(self):
        request = FakeRequestChannel(FakeApiResponse(True, {"ip": "203.0.113.9"}))
        self.assertEqual(signup.check_exit_ip(FakeContextWithRequest(request)), "203.0.113.9")
        self.assertEqual(len(request.calls), 1)
        self.assertNotIn("httpbin", request.calls[0][0])

    def test_exit_ip_is_none_when_the_channel_is_missing_or_broken(self):
        cases = [
            object(),
            FakeContextWithRequest(FakeRequestChannel(raises=True)),
            FakeContextWithRequest(FakeRequestChannel(FakeApiResponse(False))),
            FakeContextWithRequest(FakeRequestChannel(FakeApiResponse(True, {"ip": ""}))),
            FakeContextWithRequest(FakeRequestChannel(FakeApiResponse(True, ValueError("bad json")))),
        ]
        for context in cases:
            self.assertIsNone(signup.check_exit_ip(context))

    def test_worker_no_longer_navigates_to_an_ip_echo_service(self):
        source = (ROOT / "desktop" / "signup-task.py").read_text(encoding="utf-8")
        # The docstring may quote the old call; only an executable goto counts.
        self.assertFalse(
            re.search(r"""page\.goto\(\s*["']https://httpbin\.org/ip["']\s*,""", source),
            "the session's first page load must be Microsoft's",
        )
        self.assertIn("check_exit_ip", source)


class FakeEntryLink:
    def __init__(self, href=None, on_click=None, raises=False):
        self._href = href
        self._on_click = on_click
        self._raises = raises
        self.clicks = 0

    def get_attribute(self, name):
        if self._raises:
            raise RuntimeError("detached")
        return self._href if name == "href" else None

    def scroll_into_view_if_needed(self):
        return None

    def click(self):
        self.clicks += 1
        if self._on_click:
            self._on_click()


class FakeNavPage:
    def __init__(self, url="https://www.microsoft.com/en-us/microsoft-365/outlook/log-in", on_goto=None):
        self.url = url
        self._on_goto = on_goto
        self.gotos = []
        self.context = None

    def goto(self, url, wait_until=None, timeout=None):
        self.gotos.append(url)
        if self._on_goto:
            self._on_goto(self, url)
        else:
            self.url = url

    def wait_for_load_state(self, *_args, **_kwargs):
        return None

    def wait_for_timeout(self, _ms):
        return None

    def is_closed(self):
        return False


class FakePageList:
    def __init__(self, pages):
        self.pages = list(pages)

    def __iter__(self):
        return iter(list(self.pages))

    def __reversed__(self):
        return reversed(list(self.pages))


class FakeFieldLocator:
    def __init__(self, box):
        self._box = box

    def count(self):
        return 1 if self._box else 0

    def is_visible(self):
        return bool(self._box)

    def bounding_box(self):
        return self._box

    @property
    def first(self):
        return self


class FakeMouse:
    def __init__(self):
        self.moves = []

    def move(self, x, y, steps=None):
        self.moves.append((x, y, steps))


class FakeFormPage:
    def __init__(self, box=None):
        self._field = FakeFieldLocator(box)
        self.mouse = FakeMouse()

    def locator(self, _selector):
        return self._field


class OutlookSignupEntryTest(unittest.TestCase):
    """The signup page must be booted once, already in en-US, with the click still available."""

    def _wire(self, page, pages=None):
        context = FakePageList(pages if pages is not None else [page])
        page.context = context
        return context

    def test_entry_link_url_is_localised_before_the_first_signup_load(self):
        link = FakeEntryLink("https://signup.live.com/signup?lic=1")
        page = FakeNavPage()
        self._wire(page)
        opened = signup.open_signup_page(page, link, timeout=2000)
        self.assertIs(opened, page)
        self.assertEqual(link.clicks, 0, "a direct href must not need the click (and its extra page load)")
        self.assertEqual(len(page.gotos), 1, "the signup page must be opened exactly once")
        self.assertIn("mkt=en-US", page.gotos[0])

    def test_entry_link_url_that_is_already_english_is_untouched(self):
        href = "https://signup.live.com/signup?lic=1&mkt=en-US"
        self.assertEqual(signup.signup_entry_url(FakeEntryLink(href)), href)

    def test_entry_link_url_ignores_redirectors_relative_hrefs_and_detached_links(self):
        for href in (None, "", "/signup", "https://go.microsoft.com/fwlink/?linkid=1", "javascript:void(0)"):
            self.assertIsNone(signup.signup_entry_url(FakeEntryLink(href)), repr(href))
        self.assertIsNone(signup.signup_entry_url(FakeEntryLink(raises=True)))

    def test_direct_entry_falls_back_to_the_click_when_it_does_not_land_on_signup(self):
        def redirect_away(pg, _url):
            pg.url = "https://login.live.com/oauth20_authorize.srf?client_id=x"

        page = FakeNavPage(on_goto=redirect_away)
        signup_tab = FakeNavPage("https://signup.live.com/signup?lic=1&mkt=en-US")
        context = self._wire(page)
        link = FakeEntryLink("https://signup.live.com/signup?lic=1", on_click=lambda: context.pages.append(signup_tab))
        opened = signup.open_signup_page(page, link, timeout=2000)
        self.assertIs(opened, signup_tab)
        self.assertEqual(link.clicks, 1)

    def test_click_path_rewrites_the_locale_only_when_it_has_to(self):
        page = FakeNavPage("https://signup.live.com/signup?lic=1&mkt=fr-FR")
        link = FakeEntryLink()
        self._wire(page)
        opened = signup.open_signup_page(page, link, timeout=2000)
        self.assertIs(opened, page)
        self.assertEqual(link.clicks, 1)
        self.assertEqual(len(page.gotos), 1)
        self.assertIn("mkt=en-US", page.gotos[0])

    def test_click_path_leaves_an_english_page_alone(self):
        page = FakeNavPage("https://signup.live.com/signup?lic=1&mkt=en-US")
        link = FakeEntryLink()
        self._wire(page)
        signup.open_signup_page(page, link, timeout=2000)
        self.assertEqual(page.gotos, [], "an English page must not be reloaded")

    def test_form_prime_moves_the_pointer_over_the_form_before_typing(self):
        page = FakeFormPage({"x": 400, "y": 300, "width": 300, "height": 40})
        signup.prime_signup_form(page, dwell_seconds=0)
        self.assertTrue(3 <= len(page.mouse.moves) <= 5)
        for x, y, steps in page.mouse.moves:
            self.assertGreaterEqual(x, 8)
            self.assertGreaterEqual(y, 8)
            self.assertTrue(8 <= steps <= 18)

    def test_form_prime_never_raises_on_a_broken_page(self):
        class BrokenPage:
            @property
            def mouse(self):
                raise RuntimeError("no mouse")

            def locator(self, _selector):
                raise RuntimeError("no locator")

        signup.prime_signup_form(BrokenPage(), dwell_seconds=0)


class OutlookProxyProbeTest(unittest.TestCase):
    """The proxy check must prove the tunnel without booting a page in the signup session."""

    def test_proxy_url_includes_scheme_and_escaped_credentials(self):
        self.assertIsNone(signup.proxy_url_with_credentials(None))
        self.assertIsNone(signup.proxy_url_with_credentials({"server": ""}))
        self.assertEqual(
            signup.proxy_url_with_credentials({"server": "http://192.0.2.10:8080"}),
            "http://192.0.2.10:8080",
        )
        self.assertEqual(
            signup.proxy_url_with_credentials(
                {"server": "http://192.0.2.10:8080", "username": "us er", "password": "p@ss:w"}
            ),
            "http://us%20er:p%40ss%3Aw@192.0.2.10:8080",
        )
        self.assertEqual(
            signup.proxy_url_with_credentials({"server": "socks5://192.0.2.11:1080"}),
            "socks5://192.0.2.11:1080",
        )

    def test_proxy_probe_reads_the_exit_ip_through_the_tunnel(self):
        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *_exc):
                return None

            def read(self, _size):
                return b'{"ip": "198.51.100.7"}'

        opened = {}

        def factory(handler):
            opened["handler"] = handler

            class Opener:
                def open(self, url, timeout=None):
                    opened["url"] = url
                    opened["timeout"] = timeout
                    return FakeResponse()

            return Opener()

        ip = signup.check_proxy_endpoint({"server": "http://192.0.2.10:8080"}, opener_factory=factory)
        self.assertEqual(ip, "198.51.100.7")
        self.assertEqual(opened["url"], "https://api.ipify.org?format=json")
        self.assertEqual(opened["handler"].proxies["https"], "http://192.0.2.10:8080")

    def test_proxy_probe_is_none_when_the_tunnel_or_the_payload_fails(self):
        def raising_factory(_handler):
            class Opener:
                def open(self, *_args, **_kwargs):
                    raise RuntimeError("tunnel down")

            return Opener()

        self.assertIsNone(
            signup.check_proxy_endpoint({"server": "http://192.0.2.10:8080"}, opener_factory=raising_factory)
        )
        self.assertIsNone(signup.check_proxy_endpoint(None, opener_factory=raising_factory))


class FakeRiskResponse:
    def __init__(self, url, status, body="", headers=None):
        self.url = url
        self.status = status
        self._body = body
        self._headers = headers

    def text(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body

    def all_headers(self):
        if self._headers is None:
            raise RuntimeError("headers unavailable")
        return dict(self._headers)


class FakeRiskPage:
    """Only what the watcher uses: an event bus."""

    def __init__(self):
        self.handlers = {}

    def on(self, event, handler):
        self.handlers.setdefault(event, []).append(handler)

    def emit(self, event, response):
        for handler in self.handlers.get(event, []):
            handler(response)


RISK_VERIFY_URL = (
    "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/api/v1.0/risk/verify"
)
# Verbatim from the R1 direct-IP run on 2026-12-13 (see observe-20261213-145455.json).
RISK_BLOCK_BODY = (
    '{"error":{"code":"forbidden","message":"AADSTS7005116: The request was blocked.",'
    '"timestamp":"2026-12-13 19:56:27Z","traceId":"24d083cc-ca8c-4c05-9bcf-97ba9ae5c900",'
    '"correlationId":"386406b7-1b15-bc54-47d7-b1369510921e","innerError":{"code":"riskBlock"}}}'
)


class OutlookRiskVerdictTest(unittest.TestCase):
    """The block page is a rendering; `risk/verify` is the verdict and it carries a code."""

    def test_parse_reads_the_aadsts_code_and_correlation_from_the_real_answer(self):
        verdict = signup._parse_risk_verdict(403, RISK_BLOCK_BODY)
        self.assertEqual(verdict["status"], 403)
        self.assertEqual(verdict["aadsts"], "AADSTS7005116")
        self.assertEqual(verdict["code"], "riskBlock")
        self.assertEqual(verdict["correlationId"], "386406b7-1b15-bc54-47d7-b1369510921e")
        self.assertIn("The request was blocked", verdict["message"])
        self.assertIsNone(verdict["endpoint"], "no url supplied means no endpoint claimed")

    def test_parse_names_the_call_that_was_refused(self):
        verdict = signup._parse_risk_verdict(
            403, RISK_BLOCK_BODY, url=RISK_VERIFY_URL, method="post"
        )
        self.assertEqual(verdict["method"], "POST")
        self.assertIn("/api/v1.0/risk/verify", verdict["endpoint"])
        self.assertNotIn("?", verdict["endpoint"])

    def test_parse_survives_a_non_json_or_empty_body(self):
        self.assertIsNone(signup._parse_risk_verdict(403, "")["aadsts"])
        self.assertIsNone(signup._parse_risk_verdict(403, "<html>go away</html>")["aadsts"])
        self.assertEqual(signup._parse_risk_verdict(403, "AADSTS7005116")["aadsts"], "AADSTS7005116")

    def test_watcher_only_treats_a_failing_verify_as_a_verdict(self):
        page = FakeRiskPage()
        watcher = signup.RiskVerdictWatcher()
        watcher.attach(page)
        page.emit("response", FakeRiskResponse(RISK_VERIFY_URL, 200, '{"riskInitializationData":[]}'))
        self.assertIsNone(watcher.poll(), "a 200 means the gate accepted the submission")
        page.emit("response", FakeRiskResponse(RISK_VERIFY_URL, 403, RISK_BLOCK_BODY))
        self.assertEqual(watcher.poll()["code"], "riskBlock")

    def test_watcher_ignores_unrelated_and_unreadable_responses(self):
        page = FakeRiskPage()
        watcher = signup.RiskVerdictWatcher()
        watcher.attach(page)
        page.emit("response", FakeRiskResponse("https://signup.live.com/API/CheckAvailableSigninNames", 403, "{}"))
        self.assertIsNone(watcher.poll())
        page.emit("response", FakeRiskResponse(RISK_VERIFY_URL, 403, RuntimeError("response closed")))
        self.assertEqual(watcher.poll()["status"], 403)
        self.assertIsNone(watcher.poll()["aadsts"], "an unreadable body still reports the status")

    def test_watcher_never_raises_when_the_page_cannot_be_instrumented(self):
        class BrokenPage:
            def on(self, *_args):
                raise RuntimeError("page closed")

        page = BrokenPage()
        self.assertIs(signup.RiskVerdictWatcher().attach(page), page)

    def test_watcher_keeps_only_the_microsoft_headers_of_a_refusal(self):
        page = FakeRiskPage()
        watcher = signup.RiskVerdictWatcher()
        watcher.attach(page)
        page.emit(
            "response",
            FakeRiskResponse(
                RISK_VERIFY_URL,
                403,
                RISK_BLOCK_BODY,
                headers={
                    "x-ms-request-id": "abc-123",
                    "x-ms-ests-server": "2.1.1-MS-PROD",
                    "content-type": "application/json",
                    "set-cookie": "should-not-be-logged",
                },
            ),
        )
        headers = watcher.poll()["headers"]
        self.assertEqual(headers, {"x-ms-request-id": "abc-123", "x-ms-ests-server": "2.1.1-MS-PROD"})

    def test_watcher_survives_a_response_without_readable_headers(self):
        page = FakeRiskPage()
        watcher = signup.RiskVerdictWatcher()
        watcher.attach(page)
        page.emit("response", FakeRiskResponse(RISK_VERIFY_URL, 403, RISK_BLOCK_BODY))
        self.assertEqual(watcher.poll()["headers"], {})

    def test_check_raises_the_risk_error_as_a_block_so_the_queue_keeps_its_code(self):
        page = FakeRiskPage()
        previous = signup._RISK_WATCHER
        try:
            signup.attach_risk_watcher(page)
            self.assertIsNone(signup.check_risk_verdict("after_email"), "no answer yet is not a block")
            page.emit("response", FakeRiskResponse(RISK_VERIFY_URL, 403, RISK_BLOCK_BODY))
            with self.assertRaises(signup.SignupRiskBlockedError) as caught:
                signup.check_risk_verdict("after_name")
            error = caught.exception
            self.assertIsInstance(error, signup.SignupBlockedError)
            self.assertEqual(error.stage, "after_name")
            self.assertEqual(error.aadsts, "AADSTS7005116")
            self.assertEqual(error.risk_code, "riskBlock")
            self.assertIn("AADSTS7005116", str(error), "the log must name the verdict")
            # check_signup_blocked consults the verdict before it looks at the DOM
            with self.assertRaises(signup.SignupRiskBlockedError):
                signup.check_signup_blocked(FakeBlockedPage(), "after_name")
        finally:
            signup._RISK_WATCHER = previous

    def test_check_is_silent_before_the_watcher_is_attached(self):
        previous = signup._RISK_WATCHER
        try:
            signup._RISK_WATCHER = None
            self.assertIsNone(signup.check_risk_verdict("after_name"))
        finally:
            signup._RISK_WATCHER = previous

    def test_watcher_attaches_to_the_context_so_a_second_tab_still_counts(self):
        """`open_signup_page` can return another tab; the gate must still be visible."""

        class FakeContext(FakeRiskPage):
            pass

        class FakeTabbedPage(FakeRiskPage):
            def __init__(self, context):
                super().__init__()
                self.context = context

        context = FakeContext()
        page = FakeTabbedPage(context)
        watcher = signup.RiskVerdictWatcher()
        self.assertIs(watcher.attach(page), page)
        self.assertEqual(page.handlers.get("response", []), [], "not the landing page alone")
        self.assertEqual(len(context.handlers.get("response", [])), 1, "one listener, every tab")
        # The signup tab's response arrives through the context listener.
        context.emit("response", FakeRiskResponse(RISK_VERIFY_URL, 403, RISK_BLOCK_BODY))
        self.assertEqual(watcher.poll()["code"], "riskBlock")

    def test_dom_block_without_a_verdict_still_raises_a_plain_block(self):
        previous, previous_grace = signup._RISK_WATCHER, signup.RISK_VERDICT_GRACE_SEC
        try:
            signup._RISK_WATCHER = None
            signup.RISK_VERDICT_GRACE_SEC = 0
            with self.assertRaises(signup.SignupBlockedError) as caught:
                signup.check_signup_blocked(FakeBlockedPage(), "after_birthday")
            self.assertNotIsInstance(caught.exception, signup.SignupRiskBlockedError)
        finally:
            signup._RISK_WATCHER, signup.RISK_VERDICT_GRACE_SEC = previous, previous_grace


class FakeBlockedPage:
    """A page whose DOM already shows the block, used to prove the order in check_signup_blocked."""

    def get_by_text(self, _text):
        class Locator:
            def filter(self, **_kwargs):
                return self

            def count(self):
                return 1

        return Locator()


class RecorderCommandTest(unittest.TestCase):
    """`record-flow.py` only builds a codegen command; it must be right without a browser."""

    def setUp(self):
        spec = importlib.util.spec_from_file_location(
            "record_flow", ROOT / "desktop" / "record-flow.py"
        )
        self.recorder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.recorder)

    def options(self, **overrides):
        options = {
            "url": self.recorder.DEFAULT_URL,
            "output": ROOT / "desktop" / "recordings" / "flow.py",
            "target": "python",
            "browser": "firefox",
            "channel": "",
            "proxy": "",
            "lang": "en-US",
            "timezone": "",
            "viewport": self.recorder.DEFAULT_VIEWPORT,
            "test_id_attribute": "data-testid",
        }
        options.update(overrides)
        return options

    def test_command_keeps_the_signup_forms_test_ids_and_the_worker_viewport(self):
        command = self.recorder.build_codegen_command(self.options())
        self.assertEqual(command[:3], [sys.executable, "-m", "playwright"])
        self.assertIn("codegen", command)
        self.assertEqual(command[command.index("--test-id-attribute") + 1], "data-testid")
        self.assertEqual(command[command.index("--viewport-size") + 1], "1366,768")
        self.assertEqual(command[command.index("-b") + 1], "firefox")
        self.assertEqual(command[-1], self.recorder.DEFAULT_URL)

    def test_optional_flags_appear_only_when_set(self):
        bare = self.recorder.build_codegen_command(self.options())
        for flag in ("--proxy-server", "--timezone", "--channel"):
            self.assertNotIn(flag, bare)
        fuller = self.recorder.build_codegen_command(
            self.options(proxy="http://h:1", timezone="America/New_York", channel="chrome")
        )
        self.assertEqual(fuller[fuller.index("--proxy-server") + 1], "http://h:1")
        self.assertEqual(fuller[fuller.index("--timezone") + 1], "America/New_York")
        self.assertEqual(fuller[fuller.index("--channel") + 1], "chrome")

    def test_default_output_is_a_runnable_script_under_recordings(self):
        args = self.recorder.parse_args(["--dry-run"])
        self.assertTrue(args.dry_run)
        self.assertEqual(args.target, "python")
        self.assertEqual(self.recorder.DEFAULT_OUTPUT_DIR.name, "recordings")
        self.assertEqual(self.recorder.DEFAULT_OUTPUT_DIR.parent, ROOT / "desktop")


class ProxyInfrastructureErrorTest(unittest.TestCase):
    def test_is_proxy_launch_error_detects_tunnel_geo_and_auth_failures(self):
        self.assertTrue(signup.is_proxy_launch_error(RuntimeError("GeoTimezoneError: could not discover the egress IP")))
        self.assertTrue(signup.is_proxy_launch_error(RuntimeError("HTTP 407 Proxy Authentication Required")))
        self.assertTrue(signup.is_proxy_launch_error(RuntimeError("Page.goto: NS_ERROR_PROXY_CONNECTION_REFUSED")))
        self.assertFalse(signup.is_proxy_launch_error(RuntimeError("Playwright executable not installed")))

    def test_wrap_initial_navigation_error_tags_proxy_timeouts_but_preserves_direct_and_closed(self):
        proxy_cfg = {"server": "http://10.0.0.1:8000"}
        timeout_err = TimeoutError("Page.goto: Timeout 45000ms exceeded.")
        wrapped = signup.wrap_initial_navigation_error(timeout_err, proxy_cfg, "http://10.0.0.1:8000")
        self.assertIsNot(wrapped, timeout_err)
        self.assertIn("Proxy initial site load failed", str(wrapped))
        self.assertEqual(signup.classify_failure(wrapped), "proxy")

        closed_err = RuntimeError("Target page, context or browser has been closed")
        self.assertIs(signup.wrap_initial_navigation_error(closed_err, proxy_cfg, "http://10.0.0.1:8000"), closed_err)
        self.assertIs(signup.wrap_initial_navigation_error(timeout_err, None, "Direct (no proxy)"), timeout_err)

    def test_classify_failure_recognizes_firefox_proxy_and_network_errors(self):
        self.assertEqual(signup.classify_failure(RuntimeError("Page.goto: NS_ERROR_PROXY_CONNECTION_REFUSED")), "proxy")
        self.assertEqual(signup.classify_failure(RuntimeError("Page.goto: NS_ERROR_NET_TIMEOUT")), "proxy")


class TypingAndSettlingPacingTest(unittest.TestCase):
    def test_type_human_like_types_character_by_character_with_variable_jitter(self):
        typed_chars = []
        sleeps = []

        class FakeKeyboard:
            def type(self, ch):
                typed_chars.append(ch)

        class FakePage:
            keyboard = FakeKeyboard()

        class FakeElement:
            def __init__(self, page):
                self.page = page

            def evaluate(self, _expr):
                return True

            def focus(self):
                pass

        page = FakePage()
        el = FakeElement(page)
        orig_move = signup.human_move_and_click
        signup.human_move_and_click = lambda _p, _e: None
        try:
            signup.type_human_like(el, "Elena", page=page, min_delay=0.05, max_delay=0.15, sleep_fn=sleeps.append)
        finally:
            signup.human_move_and_click = orig_move

        self.assertEqual(typed_chars, ["E", "l", "e", "n", "a"])
        # 1 initial focus sleep + 5 per-character sleeps
        self.assertEqual(len(sleeps), 6)
        char_delays = sleeps[1:]
        for d in char_delays:
            self.assertGreaterEqual(d, 0.05)
            self.assertLessEqual(d, 0.35)

    def test_pause_between_fields_stays_within_requested_bounds(self):
        sleeps = []
        for _ in range(25):
            val = signup.pause_between_fields(0.5, 1.5, sleep_fn=sleeps.append)
            self.assertGreaterEqual(val, 0.5)
            self.assertLessEqual(val, 1.5)
        self.assertEqual(len(sleeps), 25)

    def test_fill_name_fields_pauses_between_names_and_settles_after_last_name(self):
        events = []

        class FakeInput:
            def __init__(self, label):
                self.label = label
                self.value = ""

            def or_(self, _other):
                return self

            def filter(self, **_kw):
                return self

            @property
            def first(self):
                return self

            def wait_for(self, **_kw):
                pass

            def input_value(self):
                return self.value

        first_in = FakeInput("first")
        last_in = FakeInput("last")

        class FakePage:
            def get_by_role(self, _role, name=None):
                return first_in if name and "first" in name.pattern.lower() else last_in

            def locator(self, _sel):
                return first_in

        class FakeExpect:
            def __init__(self, loc):
                self.loc = loc

            def to_have_value(self, expected):
                assert self.loc.value == expected

        def fake_type_and_verify(_page, loc, val, field_name, sleep_fn=None):
            loc.value = val
            events.append(("type", field_name, val))

        def fake_sleep(seconds):
            events.append(("sleep", seconds))

        orig_tv = signup.type_and_verify
        orig_expect = signup.expect
        signup.type_and_verify = fake_type_and_verify
        signup.expect = FakeExpect
        try:
            signup.fill_name_fields(FakePage(), "Elena", "Martinez", sleep_fn=fake_sleep)
        finally:
            signup.type_and_verify = orig_tv
            signup.expect = orig_expect

        self.assertEqual(len(events), 4)
        self.assertEqual(events[0], ("type", "First name", "Elena"))
        self.assertEqual(events[1][0], "sleep")
        self.assertGreaterEqual(events[1][1], 0.5)
        self.assertLessEqual(events[1][1], 1.5)
        self.assertEqual(events[2], ("type", "Last name", "Martinez"))
        self.assertEqual(events[3][0], "sleep")
        self.assertGreaterEqual(events[3][1], 1.1)
        self.assertLessEqual(events[3][1], 1.4)


class BrowserTypeSelectionTest(unittest.TestCase):
    def test_outlook_and_target_workers_support_camoucat_and_fpchromium(self):
        self.assertEqual(signup.normalize_browser_type(None), "camoucat")
        self.assertEqual(signup.normalize_browser_type("camoucat"), "camoucat")
        self.assertEqual(signup.normalize_browser_type("fpchromium"), "fpchromium")
        self.assertEqual(signup.normalize_browser_type("FPCHROMIUM"), "fpchromium")
        self.assertEqual(signup.browser_type_display("camoucat"), "Camoucat (Firefox)")
        self.assertEqual(signup.browser_type_display("fpchromium"), "Fingerprint-Chromium (Chrome)")
        self.assertIn(signup.host_os_for_camoucat(), ("windows", "macos", "linux"))

        target_spec = importlib.util.spec_from_file_location(
            "target_signup_task_camoucat_test", ROOT / "desktop" / "target-signup-task.py"
        )
        target_mod = importlib.util.module_from_spec(target_spec)
        target_spec.loader.exec_module(target_mod)
        self.assertEqual(target_mod.normalize_browser_type(None), "camoucat")
        self.assertEqual(target_mod.normalize_browser_type("fpchromium"), "fpchromium")
        self.assertEqual(target_mod.browser_type_display("camoucat"), "Camoucat (Firefox)")
        self.assertEqual(target_mod.browser_type_display("fpchromium"), "Fingerprint-Chromium (Chrome)")
        self.assertIn(target_mod.host_os_for_camoucat(), ("windows", "macos", "linux"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
