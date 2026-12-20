"""Migration ``zzzb364a1b2c3`` lets a provider attempt record ``provider_accepted`` (#364).

On a migrated SQLite database: at the previous revision the event type is refused; at head it is
accepted and the CHECK matches the model word for word; downgrade refuses while such an event exists
and, with none, restores the previous CHECK. The PostgreSQL side (the Worker role appending the event)
is in ``tests/test_postgres_runtime_wiring.py``.
"""
from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import uuid
from pathlib import Path

from sqlalchemy import CheckConstraint

from app.generation.models import ProviderAttemptEventRecord

ROOT = Path(__file__).resolve().parents[1]
REVISION, DOWN_REVISION = "zzzb364a1b2c3", "zzza321a1b2c3"
CHECK = "ck_provider_attempt_events_ck_provider_attempt_event_type"
PREVIOUS = ("dispatch_started", "response_received", "failure_classified", "usage_reported",
            "certainty_resolved", "reconciled", "legacy_state_imported")


class ProviderAcceptedEventMigrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="marketai-provider-accepted-")
        self.addCleanup(self.temp.cleanup)
        self.database = Path(self.temp.name) / "migration.db"
        self.environment = {**os.environ, "MARKETAI_DATABASE_URL": f"sqlite:///{self.database}",
                            "MARKETAI_DATA_DIR": str(Path(self.temp.name) / "data")}
        # Pinned to this revision, not head: later migrations (#380) move head on.
        self._alembic("upgrade", REVISION)

    def _run(self, *arguments: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run([sys.executable, "-m", "alembic", *arguments], cwd=ROOT, env=self.environment,
                              capture_output=True, text=True, check=False)

    def _alembic(self, *arguments: str) -> None:
        completed = self._run(*arguments)
        self.assertEqual(completed.returncode, 0, completed.stderr)

    def _revision(self) -> str:
        with sqlite3.connect(self.database) as connection:
            return connection.execute("SELECT version_num FROM alembic_version").fetchone()[0]

    def _table_sql(self) -> str:
        with sqlite3.connect(self.database) as connection:
            return connection.execute("SELECT sql FROM sqlite_master WHERE type = 'table' "
                                      "AND name = 'provider_attempt_events'").fetchone()[0]

    def _insert(self, event_type: str) -> None:
        # Raw sqlite3 leaves foreign keys off: only the CHECK under test decides.
        with sqlite3.connect(self.database) as connection:
            connection.execute(
                "INSERT INTO provider_attempt_events (id, workspace_id, provider_call_attempt_id, sequence, event_type,"
                " payload_json, evidence_refs_json, idempotency_key, executor, trace_id, request_id, created_at)"
                " VALUES (?, 'ws_acme', ?, 1, ?, '{}', '{}', ?, 'worker', '', 'req-1', '2026-12-18')",
                (f"pae_{uuid.uuid4().hex}", f"pca_{uuid.uuid4().hex[:8]}", event_type, uuid.uuid4().hex))

    def _delete_all(self) -> None:
        with sqlite3.connect(self.database) as connection:
            connection.execute("DELETE FROM provider_attempt_events")

    def test_head_accepts_the_event_with_the_models_check(self):
        self.assertEqual(self._revision(), REVISION)
        self._insert("provider_accepted")
        [model_check] = [" ".join(str(c.sqltext).split()) for c in ProviderAttemptEventRecord.__table__.constraints
                         if isinstance(c, CheckConstraint) and c.name.endswith("ck_provider_attempt_event_type")]
        self.assertIn(model_check, " ".join(self._table_sql().split()))
        with self.assertRaises(sqlite3.IntegrityError):
            self._insert("provider_guessed")

    def test_the_previous_revision_refuses_the_event(self):
        self._alembic("downgrade", DOWN_REVISION)
        self.assertEqual(self._revision(), DOWN_REVISION)
        self.assertIn(CHECK, self._table_sql())
        self.assertNotIn("provider_accepted", self._table_sql())
        with self.assertRaises(sqlite3.IntegrityError):
            self._insert("provider_accepted")
        for event_type in PREVIOUS:
            self._insert(event_type)
        # These rows have no parent attempt; the migration's foreign-key check would refuse them.
        self._delete_all()
        self._alembic("upgrade", REVISION)
        self._insert("provider_accepted")

    def test_downgrade_refuses_while_an_accepted_event_exists(self):
        self._insert("provider_accepted")
        refused = self._run("downgrade", DOWN_REVISION)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("provider_accepted events exist", refused.stderr)
        self.assertEqual(self._revision(), REVISION)
        self.assertIn("provider_accepted", self._table_sql())
        self._delete_all()
        self._alembic("downgrade", DOWN_REVISION)
        self.assertEqual(self._revision(), DOWN_REVISION)
