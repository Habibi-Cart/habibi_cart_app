"""Record a step of the Outlook signup flow with Playwright's own recorder.

Two ways to record, and they answer different questions:

  ``desktop/observe-signup.py --full --auto-identity --pause-at after_name``
      Opens the Playwright Inspector **inside the real session** - the patched build, the seeded
      profile, the same DOM the worker meets. Its Record button hands you the selector the worker
      should use. This is the one to use when updating the flow in ``signup-task.py``.

  ``python desktop/record-flow.py``  (this file)
      Runs ``playwright codegen`` in a stock browser. It cannot reproduce the fingerprint, the
      proxy or the profile (the worker launches through ``InvisiblePlaywright``), so the page you
      get is a *different variant* of the same form. Useful for a quick look at selectors and for
      capturing the shape of a screen the worker cannot reach, not for deciding the shipped flow.

What the generated script is not: it is a selector reference. It must never be pasted into a
worker as-is - a worker without the fingerprint, profile and pacing is exactly what the risk gate
(AADSTS7005116) exists to stop.
"""

import argparse
import shlex
import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DEFAULT_URL = "https://signup.live.com/signup?lic=1"
DEFAULT_OUTPUT_DIR = ROOT / "recordings"
# The worker's own viewport (see _enter_invisible / InvisiblePlaywright defaults).
DEFAULT_VIEWPORT = "1366,768"


def build_codegen_command(options):
    """The `playwright codegen` argv for the given options.

    Split out so the flags can be checked without launching a browser.
    """
    command = [
        sys.executable,
        "-m",
        "playwright",
        "codegen",
        "--target",
        options["target"],
        "--test-id-attribute",
        options["test_id_attribute"],
        "--lang",
        options["lang"],
        "--viewport-size",
        options["viewport"],
        "-b",
        options["browser"],
        "-o",
        str(options["output"]),
    ]
    if options.get("channel"):
        command.extend(["--channel", options["channel"]])
    if options.get("proxy"):
        command.extend(["--proxy-server", options["proxy"]])
    if options.get("timezone"):
        command.extend(["--timezone", options["timezone"]])
    command.append(options["url"])
    return command


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Record selectors with playwright codegen (stock browser, selector reference only)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "For a recording inside the real fingerprint session use:\n"
            "  python desktop/observe-signup.py --full --auto-identity --pause-at after_name"
        ),
    )
    parser.add_argument("--url", default=DEFAULT_URL, help=f"page to record (default {DEFAULT_URL})")
    parser.add_argument(
        "--output",
        help="script to write (default desktop/recordings/flow-<stamp>.py)",
    )
    parser.add_argument(
        "--target",
        default="python",
        choices=("python", "python-async", "python-pytest", "javascript", "playwright-test"),
        help="language of the recorded script (default python)",
    )
    parser.add_argument(
        "-b",
        "--browser",
        default="firefox",
        choices=("chromium", "firefox", "webkit"),
        help="stock browser to record in (default firefox: same UA family as the worker)",
    )
    parser.add_argument("--channel", default="", help='chromium channel, e.g. "chrome"')
    parser.add_argument(
        "--proxy",
        default="",
        help="proxy for the recording session, as host:port or scheme://user:pass@host:port",
    )
    parser.add_argument("--lang", default="en-US", help="locale to emulate (default en-US)")
    parser.add_argument(
        "--timezone",
        default="",
        help="time zone to emulate (default: whatever the machine reports)",
    )
    parser.add_argument(
        "--viewport",
        default=DEFAULT_VIEWPORT,
        help=f'viewport as "width,height" (default {DEFAULT_VIEWPORT})',
    )
    parser.add_argument(
        "--test-id-attribute",
        default="data-testid",
        help="attribute to use for test-id selectors (default data-testid, what the signup form uses)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="print the command without launching the recorder",
    )
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    output = (
        Path(args.output)
        if args.output
        else DEFAULT_OUTPUT_DIR / f"flow-{datetime.now().strftime('%Y%m%d-%H%M%S')}.py"
    )
    options = {
        "url": args.url,
        "output": output,
        "target": args.target,
        "browser": args.browser,
        "channel": args.channel,
        "proxy": args.proxy,
        "lang": args.lang,
        "timezone": args.timezone,
        "viewport": args.viewport,
        "test_id_attribute": args.test_id_attribute,
    }
    command = build_codegen_command(options)
    print("[record] " + " ".join(shlex.quote(part) for part in command), flush=True)
    if args.dry_run:
        return 0

    output.parent.mkdir(parents=True, exist_ok=True)
    exit_code = subprocess.call(command)
    print(f"[record] codegen exited with {exit_code}", flush=True)
    if output.exists() and output.stat().st_size:
        print(f"[record] recorded script: {output}", flush=True)
        print(
            "[record] selector reference only: the worker keeps its fingerprint, profile and "
            "pacing (see desktop/observe-signup.py --pause-at for a recording inside that session).",
            flush=True,
        )
    else:
        print("[record] no script was written (nothing recorded, or the window was closed)", flush=True)
    return 0 if exit_code == 0 else exit_code


if __name__ == "__main__":
    sys.exit(main())
