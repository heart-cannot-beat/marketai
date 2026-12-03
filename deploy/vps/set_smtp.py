#!/usr/bin/env python3
"""Store the web app's SMTP relay settings in $ADS_CONFIG_DIR/web.env (mode 600).

Run it yourself, in your own terminal, so the password never passes through a
chat or a log:

    ssh -t <user>@<server> python3 /srv/ads/src/deploy/vps/set_smtp.py

It asks for the relay host, port, user name and From address (Enter keeps the
value shown in brackets) and for the password without echoing it. Before it
writes anything it connects to the relay, requires STARTTLS and logs in; if a
step fails it names that step and writes nothing. Then it replaces only the
SMTP_* lines of web.env, keeps every other line, runs check_env.py and prints
names, never values. Re-run it to rotate the password. Afterwards recreate the
web container so it reads the new file:

    /srv/ads/src/deploy/vps/compose.sh up -d --wait web

Port: web/lib/email/sendEmail.ts connects with `secure: false` and upgrades
with STARTTLS, so use 587. Port 465 (TLS from the first byte) cannot work with
it, and the server cannot reach port 25.

Environment: ADS_CONFIG_DIR (default /srv/ads). Standard library only: it runs
with the server's system python3.
"""
from __future__ import annotations

import argparse
import getpass
import os
import re
import smtplib
import ssl
import sys
from email.utils import parseaddr
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from check_env import check, read_env_text  # noqa: E402

SMTP_KEYS = ("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM")

#: Resend's SMTP relay; any relay that offers STARTTLS on 587 works the same.
DEFAULTS = {"SMTP_HOST": "smtp.resend.com", "SMTP_PORT": "587", "SMTP_USER": "resend"}

_KEY = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_]*)=")


class SetupError(Exception):
    """A refusal whose message names a variable or a step, never a value."""


def validate(values: dict[str, str]) -> None:
    for key in SMTP_KEYS:
        value = values.get(key, "")
        if not value.strip():
            raise SetupError(f"{key} is empty")
        if "\n" in value or "\r" in value:
            raise SetupError(f"{key} contains a newline")
    if any(ch.isspace() for ch in values["SMTP_HOST"]):
        raise SetupError("SMTP_HOST contains a space")
    if not values["SMTP_PORT"].isdigit() or not 0 < int(values["SMTP_PORT"]) < 65536:
        raise SetupError("SMTP_PORT is not a port number")
    if int(values["SMTP_PORT"]) == 465:
        raise SetupError(
            "SMTP_PORT 465 needs TLS from the first byte; sendEmail.ts uses "
            "STARTTLS (secure: false). Use 587."
        )
    _name, address = parseaddr(values["SMTP_FROM"])
    if "@" not in address or address.startswith("@") or address.endswith("@"):
        raise SetupError("SMTP_FROM has no address, e.g. Acme Charge <noreply@acme.example>")


def quote(key: str, value: str) -> str:
    """Quote so Compose, bash `source` and check_env read the value verbatim.

    Same rule as migrate/import_railway_env.py: single quotes are literal for
    Compose and bash alike; Compose would interpolate `$` otherwise.
    """
    if "'" not in value:
        return f"'{value}'"
    if not any(ch in value for ch in '$"\\`'):
        return f'"{value}"'
    raise SetupError(f"{key} mixes quotes and $ or backslashes; set it by hand")


def render(text: str, values: dict[str, str]) -> str:
    """web.env with the SMTP_* lines replaced in place and every other line kept.

    A key that appears twice keeps its first position only; a key that is
    missing is appended under a comment.
    """
    lines = [f"{key}={quote(key, values[key])}" for key in SMTP_KEYS]
    wanted = dict(zip(SMTP_KEYS, lines))
    out: list[str] = []
    written: set[str] = set()
    for raw in text.splitlines():
        match = _KEY.match(raw)
        key = match.group(1) if match else None
        if key in wanted:
            if key not in written:
                out.append(wanted[key])
                written.add(key)
            continue
        out.append(raw)
    missing = [key for key in SMTP_KEYS if key not in written]
    if missing:
        out.append("# SMTP relay. Written by deploy/vps/set_smtp.py.")
        out.extend(wanted[key] for key in missing)
    return "\n".join(out) + "\n"


def write_private(path: Path, body: str) -> None:
    old_umask = os.umask(0o077)
    try:
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(body, encoding="utf-8")
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    finally:
        os.umask(old_umask)


def check_relay(values: dict[str, str], timeout: float = 20) -> None:
    """Connect, require STARTTLS, verify the certificate and log in.

    Raises SetupError naming the failed step. Nothing is sent.
    """
    host, port = values["SMTP_HOST"], int(values["SMTP_PORT"])
    try:
        client = smtplib.SMTP(host, port, timeout=timeout)
    except (OSError, smtplib.SMTPException) as exc:
        raise SetupError(f"connect to {host}:{port} failed ({type(exc).__name__})") from None
    try:
        client.ehlo()
        if not client.has_extn("starttls"):
            raise SetupError(f"{host}:{port} does not offer STARTTLS; refusing to log in in plain text")
        try:
            client.starttls(context=ssl.create_default_context())
            client.ehlo()
        except (OSError, ssl.SSLError, smtplib.SMTPException) as exc:
            raise SetupError(f"STARTTLS with {host} failed ({type(exc).__name__})") from None
        try:
            client.login(values["SMTP_USER"], values["SMTP_PASSWORD"])
        except smtplib.SMTPAuthenticationError as exc:
            raise SetupError(f"{host} refused the user name or password (SMTP {exc.smtp_code})") from None
        except smtplib.SMTPException as exc:
            raise SetupError(f"login at {host} failed ({type(exc).__name__})") from None
    except (OSError, smtplib.SMTPException) as exc:
        raise SetupError(f"connection to {host} dropped ({type(exc).__name__})") from None
    finally:
        try:
            client.quit()
        except (OSError, smtplib.SMTPException):
            client.close()


def read_current(text: str) -> dict[str, str]:
    """Current non-secret SMTP_* values, offered as defaults on a re-run."""
    current = read_env_text(text)
    return {key: current[key] for key in SMTP_KEYS if key != "SMTP_PASSWORD" and current.get(key)}


def _ask(prompt: str, default: str | None) -> str:
    suffix = f" [{default}]" if default else ""
    answer = input(f"{prompt}{suffix}: ").strip()
    return answer or (default or "")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--config-dir",
        type=Path,
        default=Path(os.environ.get("ADS_CONFIG_DIR", "/srv/ads")),
    )
    args = parser.parse_args()
    target = args.config_dir / "web.env"

    if not sys.stdin.isatty():
        print("Run this in an interactive terminal (ssh -t).", file=sys.stderr)
        return 1
    if not target.is_file():
        print(f"{target} does not exist.", file=sys.stderr)
        return 1

    text = target.read_text(encoding="utf-8")
    defaults = {**DEFAULTS, **read_current(text)}
    values = {
        "SMTP_HOST": _ask("SMTP host", defaults.get("SMTP_HOST")),
        "SMTP_PORT": _ask("SMTP port (STARTTLS)", defaults.get("SMTP_PORT")),
        "SMTP_USER": _ask("SMTP user name", defaults.get("SMTP_USER")),
        "SMTP_FROM": _ask(
            "From, e.g. Acme Charge <noreply@acme.example>", defaults.get("SMTP_FROM")
        ),
    }
    print(
        f"Will log in to {values['SMTP_HOST']}:{values['SMTP_PORT']} as user "
        f"{values['SMTP_USER']!r} and send as {values['SMTP_FROM']!r}."
    )
    values["SMTP_PASSWORD"] = getpass.getpass("SMTP password or API key (hidden): ")

    try:
        validate(values)
        body = render(text, values)
        check_relay(values)
    except SetupError as exc:
        print(f"Stopped: {exc}. Nothing was written.", file=sys.stderr)
        return 1
    print(f"Relay check: STARTTLS and login at {values['SMTP_HOST']} OK")

    write_private(target, body)
    values.clear()
    print(f"Wrote {', '.join(SMTP_KEYS)} to {target} (mode 600).")

    problems = check(args.config_dir)
    for problem in problems:
        print(f"  ✗ {problem}")
    if problems:
        print(f"env check: {len(problems)} problem(s)")
        return 1
    print("env check: every service matches its contract")
    print("Next: /srv/ads/src/deploy/vps/compose.sh up -d --wait web")
    return 0


if __name__ == "__main__":
    sys.exit(main())
