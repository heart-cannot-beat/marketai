"""deploy/vps/set_smtp.py writes only the SMTP_* lines of web.env, privately.

Fictional values only. A local fake relay checks that the setter never logs
in without STARTTLS; no real mail server is contacted.
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
import socketserver
import stat
import subprocess
import sys
import tempfile
import threading
import unittest

REPO = pathlib.Path(__file__).resolve().parents[1]
VPS = REPO / "deploy" / "vps"


def _load(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


check_env = _load("check_env", VPS / "check_env.py")
set_smtp = _load("set_smtp", VPS / "set_smtp.py")

PASSWORD = "fake-relay-password-$1'x"  # a quote together with `$`: no quoting carries it
VALUES = {
    "SMTP_HOST": "smtp.relay.example",
    "SMTP_PORT": "587",
    "SMTP_USER": "relay-user",
    "SMTP_PASSWORD": "fake-relay-password",
    "SMTP_FROM": "Acme Charge's team <noreply@acme.example>",
}
WEB_ENV = (
    "# Written by deploy/vps/migrate/import_railway_env.py. Mode 600.\n"
    "APP_URL='https://app.acme.example'\n"
    "NEXTAUTH_SECRET='n3xt$auth/secret'\n"
    "SMTP_FROM=''\n"
    "SMTP_HOST=''\n"
    "SMTP_HOST='stale.example'\n"
    "SMTP_PASSWORD=''\n"
)


class RenderTests(unittest.TestCase):
    def test_replaces_smtp_lines_in_place_and_keeps_every_other_line(self) -> None:
        out = set_smtp.render(WEB_ENV, VALUES).splitlines()
        self.assertEqual(out[0], "# Written by deploy/vps/migrate/import_railway_env.py. Mode 600.")
        self.assertEqual(out[1], "APP_URL='https://app.acme.example'")
        self.assertEqual(out[2], "NEXTAUTH_SECRET='n3xt$auth/secret'")
        self.assertEqual(out[3], '''SMTP_FROM="Acme Charge's team <noreply@acme.example>"''')
        self.assertEqual(out[4], "SMTP_HOST='smtp.relay.example'")
        self.assertEqual(out[5], "SMTP_PASSWORD='fake-relay-password'")
        # The duplicate SMTP_HOST is gone; the two missing keys are appended.
        self.assertEqual(sum(line.startswith("SMTP_HOST=") for line in out), 1)
        self.assertEqual(out[-2:], ["SMTP_PORT='587'", "SMTP_USER='relay-user'"])

    def test_compose_bash_and_check_env_read_the_values_verbatim(self) -> None:
        values = {**VALUES, "SMTP_PASSWORD": "fake-relay-password-$1/x+y=="}
        body = set_smtp.render(WEB_ENV, values)
        parsed = check_env.read_env_text(body)
        for key, value in values.items():
            self.assertEqual(parsed[key], value)
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "web.env"
            path.write_text(body, encoding="utf-8")
            result = subprocess.run(
                ["bash", "-c", 'set -a; . "$1"; printf "%s\\n" "$SMTP_PASSWORD" "$SMTP_FROM"', "_", str(path)],
                capture_output=True,
                text=True,
                check=True,
            )
        self.assertEqual(result.stdout.splitlines(), [values["SMTP_PASSWORD"], values["SMTP_FROM"]])

    def test_a_value_no_quoting_can_carry_is_refused_by_name(self) -> None:
        with self.assertRaises(set_smtp.SetupError) as caught:
            set_smtp.render(WEB_ENV, {**VALUES, "SMTP_PASSWORD": PASSWORD})
        self.assertIn("SMTP_PASSWORD", str(caught.exception))
        self.assertNotIn(PASSWORD, str(caught.exception))

    def test_written_file_is_private(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "web.env"
            set_smtp.write_private(path, set_smtp.render(WEB_ENV, VALUES))
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertFalse((pathlib.Path(tmp) / "web.env.tmp").exists())

    def test_rerun_offers_current_values_except_the_password(self) -> None:
        current = set_smtp.read_current(set_smtp.render(WEB_ENV, VALUES))
        self.assertNotIn("SMTP_PASSWORD", current)
        self.assertEqual(current["SMTP_FROM"], VALUES["SMTP_FROM"])


class ValidateTests(unittest.TestCase):
    def test_complete_values_pass(self) -> None:
        set_smtp.validate(VALUES)

    def test_port_465_is_refused_because_send_email_uses_starttls(self) -> None:
        with self.assertRaisesRegex(set_smtp.SetupError, "587"):
            set_smtp.validate({**VALUES, "SMTP_PORT": "465"})

    def test_every_value_is_required(self) -> None:
        for key in set_smtp.SMTP_KEYS:
            with self.subTest(key=key), self.assertRaisesRegex(set_smtp.SetupError, key):
                set_smtp.validate({**VALUES, key: " "})

    def test_from_needs_an_address(self) -> None:
        with self.assertRaisesRegex(set_smtp.SetupError, "SMTP_FROM"):
            set_smtp.validate({**VALUES, "SMTP_FROM": "Acme Charge"})

    def test_a_newline_is_refused_without_echoing_the_value(self) -> None:
        with self.assertRaises(set_smtp.SetupError) as caught:
            set_smtp.validate({**VALUES, "SMTP_PASSWORD": "fake\npassword"})
        self.assertIn("SMTP_PASSWORD", str(caught.exception))
        self.assertNotIn("fake", str(caught.exception))


class _PlainRelay(socketserver.StreamRequestHandler):
    """Speaks just enough SMTP: EHLO without STARTTLS, records every command."""

    commands: list[str] = []

    def handle(self) -> None:
        self.wfile.write(b"220 relay.acme.example ESMTP\r\n")
        for raw in self.rfile:
            line = raw.decode("ascii", "replace").strip()
            type(self).commands.append(line.split(" ", 1)[0].upper())
            verb = line.split(" ", 1)[0].upper()
            if verb == "EHLO":
                self.wfile.write(b"250-relay.acme.example\r\n250 AUTH PLAIN LOGIN\r\n")
            elif verb == "QUIT":
                self.wfile.write(b"221 bye\r\n")
                return
            else:
                self.wfile.write(b"502 not here\r\n")


class RelayCheckTests(unittest.TestCase):
    def test_a_relay_without_starttls_never_sees_the_password(self) -> None:
        _PlainRelay.commands = []
        server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), _PlainRelay)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        port = server.server_address[1]
        values = {**VALUES, "SMTP_HOST": "127.0.0.1", "SMTP_PORT": str(port)}
        with self.assertRaisesRegex(set_smtp.SetupError, "STARTTLS") as caught:
            set_smtp.check_relay(values, timeout=5)
        self.assertNotIn(VALUES["SMTP_PASSWORD"], str(caught.exception))
        self.assertNotIn("AUTH", _PlainRelay.commands)

    def test_an_unreachable_relay_names_the_connect_step(self) -> None:
        with socketserver.TCPServer(("127.0.0.1", 0), socketserver.BaseRequestHandler) as probe:
            port = probe.server_address[1]
        values = {**VALUES, "SMTP_HOST": "127.0.0.1", "SMTP_PORT": str(port)}
        with self.assertRaisesRegex(set_smtp.SetupError, "connect"):
            set_smtp.check_relay(values, timeout=5)


class ScriptTests(unittest.TestCase):
    def test_refuses_without_a_terminal_and_writes_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "web.env"
            path.write_text(WEB_ENV, encoding="utf-8")
            os.chmod(path, 0o600)
            result = subprocess.run(
                [sys.executable, str(VPS / "set_smtp.py"), "--config-dir", tmp],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("interactive terminal", result.stderr)
            self.assertEqual(path.read_text(encoding="utf-8"), WEB_ENV)

    def test_the_web_contract_keeps_smtp_optional(self) -> None:
        required, denied = check_env.read_contract("web")
        self.assertFalse(set(set_smtp.SMTP_KEYS) & (required | denied))


if __name__ == "__main__":
    unittest.main()
