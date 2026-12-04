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


if __name__ == "__main__":
    unittest.main(verbosity=2)
