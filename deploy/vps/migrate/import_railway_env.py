#!/usr/bin/env python3
"""Write the self-hosted env files from the Railway services' variables.

Runs on the server. Railway's resolved variables arrive on stdin as one JSON
object keyed by Railway service name (see from-railway.sh `env`, which pipes
`railway variables --json` for each service straight into this script over
SSH), so no value is ever shown in a terminal or written anywhere else.

    ... | python3 deploy/vps/migrate/import_railway_env.py --domain ads.example

Every secret is carried over byte for byte -- NEXTAUTH_SECRET,
MFA_ENCRYPTION_KEY, DELEGATED_SIGNING_KEY_ENCRYPTION_KEY, the entitlement
signing keys, MARKETAI_CREDENTIAL_LOCAL_KMS_SECRET, the tenant-context
secret and every role password: changing one would break existing sessions,
MFA seeds, signed records or encrypted credentials. Only these change:

  * addresses: the public origin becomes https://<domain>; the private
    Railway hosts become the compose service names (postgres:5432,
    api:8000, web:4002);
  * the bucket: AWS_* and MARKETAI_BLOB_STORE_S3_* come from r2.env (written
    by set-r2.sh) instead, and NEXT_PUBLIC_MARKETAI_STORAGE_ORIGINS is the R2
    bucket's virtual-hosted origin;
  * Railway's own RAILWAY_* variables and PORT are dropped, as is anything a
    service contract DENIES.

The Release gets only what deploy/release/release.sh reads (an allow-list),
and the old bucket's credentials go to migration/railway-bucket.env for the
one-off copy to R2 (copy-bucket.sh); delete that file after the move.

Prints file names and variable names only. Files are written mode 600.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from check_env import read_contract, read_env_file  # noqa: E402

SERVICES = {
    "web": "marketai-web",
    "api": "marketai-api",
    "worker": "marketai-worker",
    "dispatcher": "marketai-dispatcher",
    "release": "marketai-release",
}

#: Supplied by r2.env for api, worker and release; never copied from Railway.
BUCKET_KEYS = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_DEFAULT_REGION",
    "AWS_ENDPOINT_URL",
    "AWS_S3_BUCKET_NAME",
    "MARKETAI_BLOB_STORE_ADAPTER",
    "MARKETAI_BLOB_STORE_S3_BUCKET",
    "MARKETAI_BLOB_STORE_S3_ENDPOINT_URL",
    "MARKETAI_BLOB_STORE_S3_REGION",
    "MARKETAI_BLOB_STORE_S3_ADDRESSING_STYLE",
    "MARKETAI_BLOB_STORE_S3_ACCESS_KEY_ID",
    "MARKETAI_BLOB_STORE_S3_SECRET_ACCESS_KEY",
)

#: What deploy/release/release.sh (and apply-roles.sh, for the first
#: bootstrap of the new cluster) reads.
RELEASE_KEEP = (
    "CONTROL_OWNER_DATABASE_URL",
    "DOMAIN_OWNER_DATABASE_URL",
    "MARKETAI_DATABASE_URL",
    "MIGRATION_DATABASE_URL",
    "SUPERUSER_DATABASE_URL",
    "CONTROL_OWNER_PASSWORD",
    "CONTROL_APP_PASSWORD",
    "DOMAIN_OWNER_PASSWORD",
    "DOMAIN_APP_PASSWORD",
    "DOMAIN_API_PASSWORD",
    "DOMAIN_WORKER_PASSWORD",
    "DOMAIN_READONLY_PASSWORD",
    "MARKETAI_TENANT_CONTEXT_SECRET",
)

DATABASE_URL_KEYS = (
    "DATABASE_URL",
    "MARKETAI_DATABASE_URL",
    "CONTROL_OWNER_DATABASE_URL",
    "DOMAIN_OWNER_DATABASE_URL",
    "MIGRATION_DATABASE_URL",
    "SUPERUSER_DATABASE_URL",
)


class ImportError_(RuntimeError):
    """A refusal whose message names variables, never values."""


def database_url_for_compose(url: str) -> str:
    """Point a Railway database URL at the compose `postgres` service.

    User, password, database, driver suffix (``postgresql+psycopg``) and other
    query parameters stay; only the host, port and ``sslmode`` change (the
    database is on the product's private network, without TLS).
    """
    parts = urlsplit(url)
    if not parts.scheme.startswith("postgres") or not parts.hostname:
        raise ImportError_("not a PostgreSQL URL")
    userinfo = parts.netloc.rsplit("@", 1)[0] + "@" if "@" in parts.netloc else ""
    query = urlencode(
        [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "sslmode"]
    )
    return urlunsplit((parts.scheme, f"{userinfo}postgres:5432", parts.path, query, ""))


def storage_origin(r2: dict[str, str]) -> str:
    endpoint = urlsplit(r2["MARKETAI_BLOB_STORE_S3_ENDPOINT_URL"])
    bucket = r2["MARKETAI_BLOB_STORE_S3_BUCKET"]
    if endpoint.scheme != "https" or not endpoint.hostname:
        raise ImportError_("MARKETAI_BLOB_STORE_S3_ENDPOINT_URL must be https")
    if r2.get("MARKETAI_BLOB_STORE_S3_ADDRESSING_STYLE", "virtual") == "path":
        return f"https://{endpoint.netloc}"
    return f"https://{bucket}.{endpoint.netloc}"


def _base(variables: dict[str, str], service: str) -> dict[str, str]:
    _, denied = read_contract(service)
    return {
        key: value
        for key, value in variables.items()
        if not key.startswith("RAILWAY_")
        and key != "PORT"
        and key not in denied
        and key not in BUCKET_KEYS
    }


def build_files(
    railway: dict[str, dict[str, str]], r2: dict[str, str], domain: str
) -> dict[str, dict[str, str]]:
    origin = f"https://{domain}"
    missing = [rail for rail in SERVICES.values() if rail not in railway]
    if missing:
        raise ImportError_(f"no variables for: {', '.join(missing)}")

    files: dict[str, dict[str, str]] = {}

    web = _base(railway["marketai-web"], "web")
    web.update(
        APP_URL=origin,
        NEXTAUTH_URL=origin,
        DOMAIN_API_BASE_URL="http://api:8000",
        NEXT_PUBLIC_MARKETAI_STORAGE_ORIGINS=storage_origin(r2),
    )
    files["web.env"] = web

    for service in ("api", "worker"):
        values = _base(railway[SERVICES[service]], service)
        values["MARKETAI_CONTROL_PLANE_INTERNAL_BASE_URL"] = "http://web:4002"
        if service == "api":
            values["DELEGATED_JWKS_URL"] = "http://web:4002/.well-known/jwks.json"
        files[f"{service}.env"] = values

    dispatcher = _base(railway["marketai-dispatcher"], "dispatcher")
    dispatcher["DOMAIN_API_BASE_URL"] = "http://api:8000"
    files["dispatcher.env"] = dispatcher

    release_source = railway["marketai-release"]
    absent = [key for key in RELEASE_KEEP if not release_source.get(key)]
    if absent:
        raise ImportError_(f"release is missing: {', '.join(absent)}")
    release = {key: release_source[key] for key in RELEASE_KEEP}
    release.update(
        MARKETAI_BLOB_STORE_BROWSER_ORIGINS=origin,
        # The R2 token reaches only the bucket's objects; the CORS rule is set
        # once in the R2 dashboard and the Release checks it by preflight.
        MARKETAI_BLOB_STORE_BROWSER_CORS="verify",
        DEPLOY_ENVIRONMENT="production",
    )
    files["release.env"] = release

    for values in files.values():
        for key in DATABASE_URL_KEYS:
            if key in values:
                values[key] = database_url_for_compose(values[key])

    # Railway's superuser URL names Railway's own default database
    # ("railway"); the superuser connects to the one every cluster has.
    superuser = urlsplit(release["SUPERUSER_DATABASE_URL"])._replace(path="/postgres")
    release["SUPERUSER_DATABASE_URL"] = urlunsplit(superuser)
    files["postgres.env"] = {
        "POSTGRES_USER": unquote(superuser.username or ""),
        "POSTGRES_PASSWORD": unquote(superuser.password or ""),
    }

    api_source = railway["marketai-api"]
    files["migration/railway-bucket.env"] = {
        "RAILWAY_BUCKET_ACCESS_KEY_ID": api_source.get("AWS_ACCESS_KEY_ID", ""),
        "RAILWAY_BUCKET_SECRET_ACCESS_KEY": api_source.get("AWS_SECRET_ACCESS_KEY", ""),
        "RAILWAY_BUCKET_NAME": api_source.get("MARKETAI_BLOB_STORE_S3_BUCKET", ""),
        "RAILWAY_BUCKET_ENDPOINT": api_source.get("MARKETAI_BLOB_STORE_S3_ENDPOINT_URL", ""),
        "RAILWAY_BUCKET_REGION": api_source.get("MARKETAI_BLOB_STORE_S3_REGION", "") or "auto",
        "RAILWAY_BUCKET_ADDRESSING_STYLE": api_source.get(
            "MARKETAI_BLOB_STORE_S3_ADDRESSING_STYLE", ""
        )
        or "virtual",
    }

    leftovers = sorted(
        f"{name}:{key}"
        for name, values in files.items()
        if not name.startswith("migration/")
        for key, value in values.items()
        if "railway.internal" in value or ".up.railway.app" in value
    )
    if leftovers:
        raise ImportError_(f"still pointing at Railway: {', '.join(leftovers)}")
    return files


def _quote_for_env_file(key: str, value: str) -> str:
    """Quote so Compose, bash `source` and check_env read the value verbatim.

    Compose interpolates ``$`` in unquoted and double-quoted env_file values;
    single quotes are literal for Compose and bash alike.
    """
    if "\n" in value or "\r" in value:
        raise ImportError_(f"{key} contains a newline; env files cannot hold it")
    if "'" not in value:
        return f"'{value}'"
    if not any(ch in value for ch in '$"\\`'):
        return f'"{value}"'
    raise ImportError_(f"{key} mixes quotes and $ or backslashes; set it by hand")


def write_files(config_dir: Path, files: dict[str, dict[str, str]]) -> None:
    # Render every file first, so a value that cannot be written leaves all
    # existing files untouched.
    bodies = {
        name: "# Written by deploy/vps/migrate/import_railway_env.py. Mode 600.\n"
        + "".join(
            f"{key}={_quote_for_env_file(key, value)}\n"
            for key, value in sorted(values.items())
        )
        for name, values in files.items()
    }
    old_umask = os.umask(0o077)
    try:
        for name, body in bodies.items():
            path = config_dir / name
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            tmp = path.with_name(path.name + ".tmp")
            tmp.write_text(body, encoding="utf-8")
            os.chmod(tmp, 0o600)
            os.replace(tmp, path)
    finally:
        os.umask(old_umask)


def update_build_env(config_dir: Path, web: dict[str, str], domain: str) -> None:
    path = config_dir / "build.env"
    values = read_env_file(path) if path.is_file() else {}
    values["ADS_DOMAIN"] = domain
    values["NEXT_PUBLIC_MARKETAI_STORAGE_ORIGINS"] = web["NEXT_PUBLIC_MARKETAI_STORAGE_ORIGINS"]
    values["NEXT_PUBLIC_MARKETAI_ADS_FIRST"] = web.get("NEXT_PUBLIC_MARKETAI_ADS_FIRST", "")
    write_files(config_dir, {"build.env": values})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--domain", required=True, help="public host name, e.g. ads.example")
    parser.add_argument(
        "--config-dir",
        type=Path,
        default=Path(os.environ.get("ADS_CONFIG_DIR", "/srv/ads")),
    )
    args = parser.parse_args()

    r2_path = args.config_dir / "r2.env"
    if not r2_path.is_file():
        print("r2.env is missing: run deploy/vps/set-r2.sh first", file=sys.stderr)
        return 1
    try:
        railway = json.load(sys.stdin)
        files = build_files(railway, read_env_file(r2_path), args.domain)
        write_files(args.config_dir, files)
        update_build_env(args.config_dir, files["web.env"], args.domain)
    except (ImportError_, KeyError, ValueError) as exc:
        # KeyError/ValueError messages could quote input; name the type only
        # unless it is one of ours.
        detail = str(exc) if isinstance(exc, ImportError_) else type(exc).__name__
        print(f"import refused: {detail}", file=sys.stderr)
        return 1
    for name, values in sorted(files.items()):
        print(f"{name}: {len(values)} variables ({', '.join(sorted(values))})")
    print("build.env: ADS_DOMAIN, NEXT_PUBLIC_MARKETAI_STORAGE_ORIGINS, NEXT_PUBLIC_MARKETAI_ADS_FIRST")
    return 0


if __name__ == "__main__":
    sys.exit(main())
