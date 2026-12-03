"""The self-hosted deployment (deploy/vps/) keeps Railway's trust boundaries.

These tests read the compose file, drive the env checker and the Railway env
import with fictional values, and run the dump receiver -- no Docker needed.
"""
from __future__ import annotations

import base64
import gzip
import hashlib
import importlib.util
import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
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
import_env = _load("import_railway_env", VPS / "migrate" / "import_railway_env.py")

COMPOSE_TEXT = (VPS / "compose.yml").read_text(encoding="utf-8")
SERVICES = check_env.compose_services(COMPOSE_TEXT)

# Fictional values only. `$` and quotes check that env files keep them verbatim.
NEXTAUTH = "n3xt$auth/secret/with+base64=="
SMTP_FROM = "Acme Charge's team <noreply@acme.example>"
MFA_KEY = "bWZhLWtleS1mb3ItdGVzdHMtb25seS0zMi1ieXRlcyE="
TENANT = "tenant-context-secret-for-tests-32-bytes!!"
PG_SUPER = "postgresql://postgres:su%24pw@marketai-postgres.railway.internal:5432/railway"


def _railway() -> dict[str, dict[str, str]]:
    common = {
        "RAILWAY_ENVIRONMENT": "production",
        "RAILWAY_PRIVATE_DOMAIN": "x.railway.internal",
        "RAILWAY_PUBLIC_DOMAIN": "x.up.railway.app",
    }
    domain_api = "postgresql+psycopg://marketai_domain_api:api@marketai-postgres.railway.internal:5432/marketai_domain?sslmode=disable"
    domain_worker = "postgresql+psycopg://marketai_domain_worker:wk@marketai-postgres.railway.internal:5432/marketai_domain"
    control_app = "postgresql://marketai_control_app:app@marketai-postgres.railway.internal:5432/marketai_control"
    bucket = {
        "AWS_ACCESS_KEY_ID": "railway-key-id",
        "AWS_SECRET_ACCESS_KEY": "railway-secret",
        "MARKETAI_BLOB_STORE_ADAPTER": "railway_bucket",
        "MARKETAI_BLOB_STORE_S3_BUCKET": "old-bucket",
        "MARKETAI_BLOB_STORE_S3_ENDPOINT_URL": "https://t3.storage.example",
        "MARKETAI_BLOB_STORE_S3_REGION": "auto",
    }
    return {
        "marketai-web": {
            **common,
            "APP_URL": "https://marketai.up.railway.app",
            "NEXTAUTH_URL": "https://marketai.up.railway.app",
            "NEXTAUTH_SECRET": NEXTAUTH,
            "MFA_ENCRYPTION_KEY": MFA_KEY,
            "DATABASE_URL": control_app,
            "DELEGATED_SIGNING_KEY_ENCRYPTION_KEY": "signing-kek",
            "CONTROL_PLANE_TO_DOMAIN_ENTITLEMENT_TOKEN": "c2d",
            "ENTITLEMENT_SNAPSHOT_SIGNING_KEY": "snapshot-key",
            "ENTITLEMENT_SNAPSHOT_SIGNING_KEY_ID": "k1",
            "PROJECTION_SYNC_SERVICE_TOKEN": "proj",
            "DOMAIN_TO_CONTROL_PLANE_SYNC_TOKEN": "d2c",
            "DOMAIN_API_BASE_URL": "http://marketai-api.railway.internal:8000",
            "NEXT_PUBLIC_MARKETAI_STORAGE_ORIGINS": "https://old-bucket.t3.storage.example",
            "NEXT_PUBLIC_MARKETAI_ADS_FIRST": "true",
            "SMTP_FROM": SMTP_FROM,
            "PORT": "4002",
            # Must never reach web, even if someone once set it there.
            "AWS_SECRET_ACCESS_KEY": "leaked",
        },
        "marketai-api": {
            **common,
            **bucket,
            "MARKETAI_DATABASE_URL": domain_api,
            "MARKETAI_TENANT_CONTEXT_SECRET": TENANT,
            "DELEGATED_JWKS_URL": "http://marketai-web.railway.internal:4002/.well-known/jwks.json",
            "CONTROL_PLANE_TO_DOMAIN_ENTITLEMENT_TOKEN": "c2d",
            "ENTITLEMENT_VERIFICATION_KEY_RING": "k1:00",
            "MARKETAI_CONTROL_PLANE_INTERNAL_BASE_URL": "http://marketai-web.railway.internal:4002",
            "MARKETAI_PROJECTION_SYNC_SERVICE_TOKEN": "proj",
            "DOMAIN_TO_CONTROL_PLANE_SYNC_TOKEN": "d2c",
            "MARKETAI_CREDENTIAL_LOCAL_KMS_SECRET": "kms$secret",
            "PORT": "8000",
        },
        "marketai-worker": {
            **common,
            **bucket,
            "MARKETAI_DATABASE_URL": domain_worker,
            "MARKETAI_TENANT_CONTEXT_SECRET": TENANT,
            "MARKETAI_CONTROL_PLANE_INTERNAL_BASE_URL": "http://marketai-web.railway.internal:4002",
            "DOMAIN_TO_CONTROL_PLANE_SYNC_TOKEN": "d2c",
            "MARKETAI_CREDENTIAL_LOCAL_KMS_SECRET": "kms$secret",
        },
        "marketai-dispatcher": {
            **common,
            "DATABASE_URL": control_app,
            "DOMAIN_API_BASE_URL": "http://marketai-api.railway.internal:8000",
            "CONTROL_PLANE_TO_DOMAIN_ENTITLEMENT_TOKEN": "c2d",
            "ENTITLEMENT_SNAPSHOT_SIGNING_KEY": "snapshot-key",
            "ENTITLEMENT_SNAPSHOT_SIGNING_KEY_ID": "k1",
        },
        "marketai-release": {
            **common,
            **bucket,
            "CONTROL_OWNER_DATABASE_URL": "postgresql://marketai_control_owner:co@marketai-postgres.railway.internal:5432/marketai_control",
            "DOMAIN_OWNER_DATABASE_URL": "postgresql://marketai_domain_owner:do@marketai-postgres.railway.internal:5432/marketai_domain",
            "MARKETAI_DATABASE_URL": "postgresql+psycopg://marketai_domain_owner:do@marketai-postgres.railway.internal:5432/marketai_domain",
            "MIGRATION_DATABASE_URL": "postgresql://marketai_control_owner:co@marketai-postgres.railway.internal:5432/marketai_control",
            "SUPERUSER_DATABASE_URL": PG_SUPER,
            "CONTROL_OWNER_PASSWORD": "co",
            "CONTROL_APP_PASSWORD": "app",
            "DOMAIN_OWNER_PASSWORD": "do",
            "DOMAIN_APP_PASSWORD": "dapp",
            "DOMAIN_API_PASSWORD": "api",
            "DOMAIN_WORKER_PASSWORD": "wk",
            "DOMAIN_READONLY_PASSWORD": "ro",
            "MARKETAI_TENANT_CONTEXT_SECRET": TENANT,
            "NEXTAUTH_SECRET": NEXTAUTH,
            "MARKETAI_BOOTSTRAP_OWNER_PASSWORD": "not-carried",
        },
    }


R2 = {
    "MARKETAI_BLOB_STORE_ADAPTER": "s3_versionless",
    "MARKETAI_BLOB_STORE_S3_BUCKET": "uploads",
    "MARKETAI_BLOB_STORE_S3_ENDPOINT_URL": "https://account.r2.example",
    "MARKETAI_BLOB_STORE_S3_REGION": "auto",
    "MARKETAI_BLOB_STORE_S3_ADDRESSING_STYLE": "virtual",
    "AWS_ACCESS_KEY_ID": "r2-key-id",
    "AWS_SECRET_ACCESS_KEY": "r2-secret",
}


class ComposeBoundaryTests(unittest.TestCase):
    def test_every_service_is_read(self) -> None:
        self.assertEqual(
            set(SERVICES), {"postgres", "web", "api", "worker", "release", "dispatcher"}
        )

    def test_no_service_publishes_a_port(self) -> None:
        # Docker-published ports bypass the host firewall.
        for name, spec in SERVICES.items():
            with self.subTest(service=name):
                self.assertFalse(spec["ports"])
        self.assertNotRegex(COMPOSE_TEXT, r"(?m)^\s+(ports|expose):")

    def test_only_web_joins_the_shared_edge_network_under_a_prefixed_alias(self) -> None:
        on_edge = [name for name, spec in SERVICES.items() if "edge" in spec["networks"]]
        self.assertEqual(on_edge, ["web"])
        self.assertIn("aliases: [ads-web]", COMPOSE_TEXT)
        for name, spec in SERVICES.items():
            with self.subTest(service=name):
                self.assertIn("internal", spec["networks"])

    def test_bucket_credentials_reach_only_api_worker_and_release(self) -> None:
        with_r2 = sorted(n for n, s in SERVICES.items() if "r2.env" in s["env_files"])
        self.assertEqual(with_r2, ["api", "release", "worker"])

    def test_each_service_reads_its_own_env_file(self) -> None:
        for name in ("web", "api", "worker", "release", "dispatcher", "postgres"):
            with self.subTest(service=name):
                self.assertIn(f"{name}.env", SERVICES[name]["env_files"])

    def test_one_shot_services_never_start_with_the_stack(self) -> None:
        self.assertEqual(SERVICES["release"]["profiles"], ["ops"])
        self.assertEqual(SERVICES["dispatcher"]["profiles"], ["ops"])

    def test_railway_dockerfiles_are_reused(self) -> None:
        for dockerfile in (
            "deploy/railway/Dockerfile.web",
            "deploy/railway/Dockerfile.api",
            "deploy/railway/Dockerfile.worker",
            "deploy/release/Dockerfile.release",
        ):
            self.assertIn(f"dockerfile: {dockerfile}", COMPOSE_TEXT)
        self.assertEqual(COMPOSE_TEXT.count("mem_limit:"), 6)
        self.assertIn("image: postgres:16", COMPOSE_TEXT)

    def test_dispatch_timer_runs_every_five_minutes(self) -> None:
        timer = (VPS / "systemd" / "clinkai-ads-dispatch.timer").read_text()
        self.assertIn("OnCalendar=*:0/5", timer)
        service = (VPS / "systemd" / "clinkai-ads-dispatch.service").read_text()
        self.assertIn("Type=oneshot", service)
        self.assertIn("dispatch.sh", service)
        self.assertIn("flock --nonblock", (VPS / "dispatch.sh").read_text())

    def test_site_proxies_to_the_prefixed_alias(self) -> None:
        site = (VPS / "ads.caddy").read_text()
        self.assertIn("@ADS_DOMAIN@ {", site)
        self.assertIn("reverse_proxy ads-web:4002", site)

    def test_backup_hook_dumps_without_touching_the_bucket(self) -> None:
        hook = (VPS / "backup-hook.sh").read_text()
        self.assertIn("/backup-scripts/backup.sh", hook)
        self.assertIn("BACKUP_RETENTION_DAYS=0", hook)
        # The dump container is the postgres service (16 client), whose env
        # has no bucket adapter, so backup.sh writes files only.
        self.assertIn("postgres /backup-scripts/backup.sh", hook)
        self.assertNotIn("postgres.env", " ".join(SERVICES["release"]["env_files"]))
        self.assertNotIn("r2.env", SERVICES["postgres"]["env_files"])


class ImportAndCheckTests(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(lambda: subprocess.run(["rm", "-rf", str(self.dir)], check=False))
        files = import_env.build_files(_railway(), R2, "ads.example")
        import_env.write_files(self.dir, files)
        r2_body = "".join(f"{k}='{v}'\n" for k, v in R2.items())
        (self.dir / "r2.env").write_text(r2_body)
        os.chmod(self.dir / "r2.env", 0o600)
        self.files = files

    def read(self, name: str) -> dict[str, str]:
        return check_env.read_env_file(self.dir / name)

    def test_public_origin_and_private_hosts_move_to_the_server(self) -> None:
        web = self.read("web.env")
        self.assertEqual(web["APP_URL"], "https://ads.example")
        self.assertEqual(web["NEXTAUTH_URL"], "https://ads.example")
        self.assertEqual(web["DOMAIN_API_BASE_URL"], "http://api:8000")
        self.assertEqual(
            web["DATABASE_URL"],
            "postgresql://marketai_control_app:app@postgres:5432/marketai_control",
        )
        self.assertEqual(
            web["NEXT_PUBLIC_MARKETAI_STORAGE_ORIGINS"], "https://uploads.account.r2.example"
        )
        api = self.read("api.env")
        self.assertEqual(
            api["MARKETAI_DATABASE_URL"],
            "postgresql+psycopg://marketai_domain_api:api@postgres:5432/marketai_domain",
        )
        self.assertEqual(api["DELEGATED_JWKS_URL"], "http://web:4002/.well-known/jwks.json")
        self.assertEqual(api["MARKETAI_CONTROL_PLANE_INTERNAL_BASE_URL"], "http://web:4002")
        self.assertEqual(self.read("dispatcher.env")["DOMAIN_API_BASE_URL"], "http://api:8000")
        release = self.read("release.env")
        self.assertEqual(release["MARKETAI_BLOB_STORE_BROWSER_ORIGINS"], "https://ads.example")
        self.assertEqual(release["DEPLOY_ENVIRONMENT"], "production")
        for name in ("web.env", "api.env", "worker.env", "dispatcher.env", "release.env"):
            with self.subTest(file=name):
                body = (self.dir / name).read_text()
                self.assertNotIn("railway.internal", body)
                self.assertNotIn("up.railway.app", body)
                self.assertNotIn("RAILWAY_", body)

    def test_secrets_are_carried_byte_for_byte(self) -> None:
        web = self.read("web.env")
        self.assertEqual(web["NEXTAUTH_SECRET"], NEXTAUTH)
        self.assertEqual(web["MFA_ENCRYPTION_KEY"], MFA_KEY)
        self.assertEqual(web["DELEGATED_SIGNING_KEY_ENCRYPTION_KEY"], "signing-kek")
        self.assertEqual(self.read("api.env")["MARKETAI_CREDENTIAL_LOCAL_KMS_SECRET"], "kms$secret")
        self.assertEqual(self.read("worker.env")["MARKETAI_TENANT_CONTEXT_SECRET"], TENANT)
        postgres = self.read("postgres.env")
        self.assertEqual(postgres["POSTGRES_USER"], "postgres")
        self.assertEqual(postgres["POSTGRES_PASSWORD"], "su$pw")

    def test_bash_reads_the_same_values(self) -> None:
        result = subprocess.run(
            ["bash", "-c", 'set -a; . "$1"; printf "%s|%s" "$NEXTAUTH_SECRET" "$SMTP_FROM"',
             "x", str(self.dir / "web.env")],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(result.stdout, f"{NEXTAUTH}|{SMTP_FROM}")
        self.assertEqual(self.read("web.env")["SMTP_FROM"], SMTP_FROM)

    def test_a_value_no_quoting_can_carry_is_refused_by_name(self) -> None:
        railway = _railway()
        railway["marketai-web"]["SMTP_PASSWORD"] = "it's$tricky"
        files = import_env.build_files(railway, R2, "ads.example")
        with self.assertRaises(import_env.ImportError_) as caught:
            import_env.write_files(self.dir, files)
        self.assertIn("SMTP_PASSWORD", str(caught.exception))
        self.assertNotIn("tricky", str(caught.exception))

    def test_denied_and_bucket_variables_never_reach_web(self) -> None:
        web = self.read("web.env")
        self.assertNotIn("AWS_SECRET_ACCESS_KEY", web)
        self.assertNotIn("PORT", web)
        for name in ("api.env", "worker.env", "release.env"):
            with self.subTest(file=name):
                values = self.read(name)
                self.assertNotIn("AWS_ACCESS_KEY_ID", values)
                self.assertNotIn("MARKETAI_BLOB_STORE_ADAPTER", values)

    def test_release_gets_only_what_it_runs_with(self) -> None:
        release = self.read("release.env")
        self.assertNotIn("NEXTAUTH_SECRET", release)
        self.assertNotIn("MARKETAI_BOOTSTRAP_OWNER_PASSWORD", release)
        self.assertEqual(release["MARKETAI_BLOB_STORE_BROWSER_CORS"], "verify")
        # Railway's default database "railway" does not exist on the server.
        self.assertEqual(release["SUPERUSER_DATABASE_URL"], "postgresql://postgres:su%24pw@postgres:5432/postgres")

    def test_old_bucket_credentials_go_to_the_migration_file_only(self) -> None:
        old = self.read("migration/railway-bucket.env")
        self.assertEqual(old["RAILWAY_BUCKET_NAME"], "old-bucket")
        self.assertEqual(old["RAILWAY_BUCKET_ENDPOINT"], "https://t3.storage.example")

    def test_files_are_private(self) -> None:
        for path in list(self.dir.glob("*.env")) + list(self.dir.glob("migration/*.env")):
            with self.subTest(file=path.name):
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)

    def test_imported_files_satisfy_every_contract(self) -> None:
        self.assertEqual(check_env.check(self.dir), [])

    def test_checker_reports_names_never_values(self) -> None:
        web = self.dir / "web.env"
        web.write_text(web.read_text() + "AWS_ACCESS_KEY_ID='do-not-print'\nMETA_WRITE_ACCESS_TOKEN='tok'\n")
        os.chmod(self.dir / "api.env", 0o644)
        problems = check_env.check(self.dir)
        self.assertIn("web: DENIED AWS_ACCESS_KEY_ID is present", problems)
        self.assertIn("web: META_WRITE_ACCESS_TOKEN must stay empty", problems)
        self.assertIn("api.env: mode 644, must be 600", problems)
        self.assertNotIn("do-not-print", "\n".join(problems))

    def test_checker_reports_a_missing_required_variable(self) -> None:
        values = self.read("dispatcher.env")
        del values["ENTITLEMENT_SNAPSHOT_SIGNING_KEY_ID"]
        import_env.write_files(self.dir, {"dispatcher.env": values})
        self.assertIn(
            "dispatcher: REQUIRED ENTITLEMENT_SNAPSHOT_SIGNING_KEY_ID is missing or empty",
            check_env.check(self.dir),
        )

    def test_import_refuses_a_service_it_cannot_see(self) -> None:
        railway = _railway()
        del railway["marketai-dispatcher"]
        with self.assertRaises(import_env.ImportError_) as caught:
            import_env.build_files(railway, R2, "ads.example")
        self.assertIn("marketai-dispatcher", str(caught.exception))

    def test_import_script_prints_names_only(self) -> None:
        result = subprocess.run(
            [sys.executable, str(VPS / "migrate" / "import_railway_env.py"),
             "--domain", "ads.example", "--config-dir", str(self.dir)],
            input=json.dumps(_railway()),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        for secret in (NEXTAUTH, MFA_KEY, TENANT, "r2-secret", "railway-secret", "su$pw"):
            self.assertNotIn(secret, result.stdout + result.stderr)
        build = self.read("build.env")
        self.assertEqual(build["ADS_DOMAIN"], "ads.example")
        self.assertEqual(build["NEXT_PUBLIC_MARKETAI_ADS_FIRST"], "true")


class ReceiveDumpTests(unittest.TestCase):
    SQL = (
        b"--\n-- PostgreSQL database dump\n--\n\n"
        b"SET transaction_timeout = 0;\n"
        b"CREATE TABLE public.brand (id uuid NOT NULL, name text);\n"
        b"COPY public.brand (id, name) FROM stdin;\n"
        b"7f0c1d2e-0000-4000-8000-000000000001\tAcme Charge\n\\.\n\n"
        b"--\n-- PostgreSQL database dump complete\n--\n\n"
    )

    def framed(self, payload: bytes, digest_of: bytes | None = None) -> bytes:
        digest = hashlib.sha256(payload if digest_of is None else digest_of).hexdigest()
        return (
            b"Connecting...\r\n-----BEGIN DUMP-----\r\n"
            + base64.b64encode(payload)
            + b"\r\n-----END DUMP "
            + digest.encode()
            + b"-----\r\n"
        )

    def run_receiver(self, stream: bytes, target: pathlib.Path):
        return subprocess.run(
            [sys.executable, str(VPS / "migrate" / "receive_dump.py"), str(target)],
            input=stream,
            capture_output=True,
            check=False,
        )

    def test_a_verified_dump_is_written_privately(self) -> None:
        payload = gzip.compress(self.SQL + os.urandom(2048).hex().encode() + self.SQL)
        with tempfile.TemporaryDirectory() as directory:
            target = pathlib.Path(directory) / "marketai_domain.sql.gz"
            result = self.run_receiver(self.framed(payload), target)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(target.read_bytes(), payload)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
            self.assertNotIn(b"Acme Charge", result.stdout + result.stderr)

    def test_a_damaged_truncated_or_unfinished_dump_is_refused(self) -> None:
        payload = gzip.compress(self.SQL)
        unfinished = gzip.compress(self.SQL.split(b"--\n-- PostgreSQL database dump complete")[0])
        streams = {
            "sha mismatch": self.framed(payload[:-1], digest_of=payload),
            "no end marker": b"-----BEGIN DUMP-----\n" + base64.b64encode(payload),
            "cut gzip": self.framed(payload[: len(payload) // 2]),
            "not gzip": self.framed(self.SQL),
            "custom archive": self.framed(b"PGDMP" + os.urandom(64)),
            "no footer": self.framed(unfinished),
            "not a dump": self.framed(gzip.compress(b"hello\n")),
        }
        for name, stream in streams.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as directory:
                target = pathlib.Path(directory) / "x.sql.gz"
                result = self.run_receiver(stream, target)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(target.exists())
                self.assertFalse(target.with_name("x.sql.gz.part").exists())


class RestoreScriptTests(unittest.TestCase):
    def test_restore_loads_plain_sql_in_one_transaction_without_the_pg17_setting(self) -> None:
        text = (VPS / "migrate" / "restore.sh").read_text()
        self.assertIn("--single-transaction", text)
        self.assertIn("ON_ERROR_STOP=1", text)
        self.assertIn("sed '/^SET transaction_timeout = 0;$/d'", text)
        self.assertNotRegex(text, r"(?m)^[^#]*pg_restore")
        self.assertIn("deploy/release/restore-rehearsal.sh", text)
        self.assertIn("table_fingerprints.sql", text)

    def test_fingerprints_pin_every_setting_that_shapes_a_rows_text(self) -> None:
        sql = (VPS / "migrate" / "table_fingerprints.sql").read_text()
        for setting in ("TimeZone", "DateStyle", "IntervalStyle", "extra_float_digits", "bytea_output"):
            self.assertRegex(sql, rf"(?m)^SET {setting} TO ")
        self.assertIn("ORDER BY convert_to(t::text, ''UTF8'')", sql)

    def test_from_railway_dumps_plain_sql_and_needs_the_project(self) -> None:
        text = (VPS / "migrate" / "from-railway.sh").read_text()
        self.assertIn("pg_dump -Fp", text)
        self.assertIn("$db.sql.gz", text)
        self.assertIn("RAILWAY_PROJECT:?", text)
        self.assertIn("table_fingerprints.sql", text)
        self.assertIn("base64 -d | psql", text)


if __name__ == "__main__":
    unittest.main()
