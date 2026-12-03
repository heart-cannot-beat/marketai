#!/usr/bin/env python3
"""Check the self-hosted stack's env files against the service contracts.

    python3 deploy/vps/check_env.py [--config-dir /srv/ads]

Which env files each service reads comes from deploy/vps/compose.yml; what a
service must, may and must not receive comes from
deploy/railway/env/<service>.env.contract (the same contracts the Railway
deployment is held to). The Release has no contract file, so its required
names are listed here from deploy/release/release.sh.

Checks, per service: every REQUIRED name is present and non-empty, no DENIED
name is present, META_WRITE_ACCESS_TOKEN is empty everywhere, and every env
file is mode 600. Only variable names are ever printed, never values. Exits 1
on any violation; deploy.sh refuses to deploy then.

Standard library only: it runs with the server's system python3.
"""
from __future__ import annotations

import argparse
import os
import re
import stat
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
CONTRACTS = REPO / "deploy" / "railway" / "env"
COMPOSE = HERE / "compose.yml"

#: deploy/release/release.sh's pre-flight list, plus the bucket it probes.
RELEASE_REQUIRED = (
    "CONTROL_OWNER_DATABASE_URL",
    "DOMAIN_OWNER_DATABASE_URL",
    "MARKETAI_DATABASE_URL",
    "MIGRATION_DATABASE_URL",
    "SUPERUSER_DATABASE_URL",
    "DOMAIN_API_PASSWORD",
    "DOMAIN_WORKER_PASSWORD",
    "DOMAIN_READONLY_PASSWORD",
    "MARKETAI_TENANT_CONTEXT_SECRET",
    "MARKETAI_BLOB_STORE_ADAPTER",
    "MARKETAI_BLOB_STORE_S3_BUCKET",
    "MARKETAI_BLOB_STORE_S3_ENDPOINT_URL",
    "MARKETAI_BLOB_STORE_S3_REGION",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "MARKETAI_BLOB_STORE_BROWSER_ORIGINS",
    "DEPLOY_ENVIRONMENT",
)
#: Runtime credentials the Release must never hand on; it only migrates.
RELEASE_DENIED = ("NEXTAUTH_SECRET", "MFA_ENCRYPTION_KEY", "META_WRITE_ACCESS_TOKEN")

POSTGRES_REQUIRED = ("POSTGRES_USER", "POSTGRES_PASSWORD")

_KEY = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$")


def compose_services(text: str) -> dict[str, dict]:
    """A deliberately small reader for deploy/vps/compose.yml.

    Returns, per service: ``env_files`` (basenames), ``networks`` (names),
    ``ports`` (True when a ``ports``/``expose`` key exists) and ``profiles``.
    It understands exactly the shapes compose.yml uses; the tests fail if
    the file grows a shape it cannot read.
    """
    services: dict[str, dict] = {}
    in_services = False
    current: dict | None = None
    section: str | None = None
    for raw in text.splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        line = raw.strip()
        if indent == 0:
            in_services = line == "services:"
            current = None
            continue
        if not in_services:
            continue
        if indent == 2:
            name = line.rstrip(":")
            current = services.setdefault(
                name, {"env_files": [], "networks": [], "ports": False, "profiles": []}
            )
            section = None
            continue
        if current is None:
            continue
        if indent == 4:
            key, _, value = line.partition(":")
            section = key
            value = value.strip()
            if key in ("ports", "expose"):
                current["ports"] = True
            if value.startswith("[") and value.endswith("]"):
                items = [v.strip() for v in value[1:-1].split(",") if v.strip()]
                if key == "networks":
                    current["networks"].extend(items)
                elif key == "profiles":
                    current["profiles"].extend(items)
                elif key == "env_file":
                    current["env_files"].extend(i.rsplit("/", 1)[-1] for i in items)
            continue
        if indent == 6:
            if section == "env_file" and line.startswith("- "):
                current["env_files"].append(line[2:].strip().rsplit("/", 1)[-1])
            elif section == "networks":
                current["networks"].append(line.split(":", 1)[0].lstrip("- ").strip())
    return services


def read_env_file(path: Path) -> dict[str, str]:
    return read_env_text(path.read_text(encoding="utf-8"))


def read_env_text(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        match = _KEY.match(line)
        if match:
            value = match.group(2)
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            values[match.group(1)] = value
    return values


def read_contract(service: str) -> tuple[set[str], set[str]]:
    required: set[str] = set()
    denied: set[str] = set()
    path = CONTRACTS / f"{service}.env.contract"
    for raw in path.read_text(encoding="utf-8").splitlines():
        parts = raw.split("#", 1)[0].split()
        if len(parts) >= 2 and parts[0] == "REQUIRED":
            required.add(parts[1])
        elif len(parts) >= 2 and parts[0] == "DENIED":
            denied.add(parts[1])
    return required, denied


def check(config_dir: Path) -> list[str]:
    problems: list[str] = []
    services = compose_services(COMPOSE.read_text(encoding="utf-8"))
    seen_files: set[str] = set()
    for name, spec in sorted(services.items()):
        merged: dict[str, str] = {}
        for filename in spec["env_files"]:
            path = config_dir / filename
            if not path.is_file():
                problems.append(f"{name}: {filename} is missing")
                continue
            if filename not in seen_files:
                seen_files.add(filename)
                mode = stat.S_IMODE(path.stat().st_mode)
                if mode != 0o600:
                    problems.append(f"{filename}: mode {mode:o}, must be 600")
            merged.update(read_env_file(path))
        if not spec["env_files"]:
            continue
        if name == "release":
            required, denied = set(RELEASE_REQUIRED), set(RELEASE_DENIED)
        elif name == "postgres":
            required, denied = set(POSTGRES_REQUIRED), set()
        elif (CONTRACTS / f"{name}.env.contract").is_file():
            required, denied = read_contract(name)
        else:
            problems.append(f"{name}: no contract to check it against")
            continue
        for key in sorted(required):
            if not merged.get(key, "").strip():
                problems.append(f"{name}: REQUIRED {key} is missing or empty")
        for key in sorted(denied & merged.keys()):
            problems.append(f"{name}: DENIED {key} is present")
        if merged.get("META_WRITE_ACCESS_TOKEN", "").strip():
            problems.append(f"{name}: META_WRITE_ACCESS_TOKEN must stay empty")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--config-dir",
        type=Path,
        default=Path(os.environ.get("ADS_CONFIG_DIR", "/srv/ads")),
    )
    args = parser.parse_args()
    problems = check(args.config_dir)
    for problem in problems:
        print(f"  ✗ {problem}")
    if problems:
        print(f"env check: {len(problems)} problem(s)")
        return 1
    print("env check: every service matches its contract")
    return 0


if __name__ == "__main__":
    sys.exit(main())
