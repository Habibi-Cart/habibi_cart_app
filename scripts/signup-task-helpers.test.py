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


if __name__ == "__main__":
    unittest.main(verbosity=2)
