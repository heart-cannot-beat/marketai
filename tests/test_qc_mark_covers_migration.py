"""Migration ``zzzc380a1b2c3`` gives a QC mark a nullable ``covers_json`` (#380).

On a migrated SQLite database: head has the column and accepts a mark with and without it; the previous
revision has no column; downgrade refuses while a mark carries a cover and, with none (NULL covers only),
drops the column and keeps the marks.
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

ROOT = Path(__file__).resolve().parents[1]
REVISION, DOWN_REVISION = "zzzc380a1b2c3", "zzzb364a1b2c3"


class QcMarkCoversMigrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="marketai-qc-covers-")
        self.addCleanup(self.temp.cleanup)
        self.database = Path(self.temp.name) / "migration.db"
        self.environment = {**os.environ, "MARKETAI_DATABASE_URL": f"sqlite:///{self.database}",
                            "MARKETAI_DATA_DIR": str(Path(self.temp.name) / "data")}
        self._alembic("upgrade", "head")

    def _run(self, *arguments: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run([sys.executable, "-m", "alembic", *arguments], cwd=ROOT, env=self.environment,
                              capture_output=True, text=True, check=False)

    def _alembic(self, *arguments: str) -> None:
        completed = self._run(*arguments)
        self.assertEqual(completed.returncode, 0, completed.stderr)

    def _query(self, sql: str):
        with sqlite3.connect(self.database) as connection:
            return connection.execute(sql).fetchall()

    def _columns(self) -> list[str]:
        return [row[1] for row in self._query("PRAGMA table_info(marketing_ad_qc_marks)")]

    def _insert(self, covers: str | None) -> None:
        # Raw sqlite3 leaves foreign keys off: only the column under test matters.
        with sqlite3.connect(self.database) as connection:
            connection.execute(
                "INSERT INTO marketing_ad_qc_marks (id, workspace_id, project_id, asset_version_id, decision,"
                " reasons_json, note, actor_id, created_at, covers_json)"
                " VALUES (?, 'ws_acme', 'mp_1', 'av_1', 'passed', '[]', '', 'u1', '2026-12-20', ?)",
                (f"mqc_{uuid.uuid4().hex}", covers))

    def test_head_has_a_nullable_covers_column(self):
        # Later revisions move head on: this one only has to be applied (the database is at head, past it).
        self.assertIn(REVISION, self._run("history").stdout)
        self.assertIn("covers_json", self._columns())
        self._insert(None)
        self._insert('{"copy_hash": "h", "check_id": "c"}')

    def test_the_previous_revision_has_no_column(self):
        self._alembic("downgrade", DOWN_REVISION)
        self.assertNotIn("covers_json", self._columns())
        self._alembic("upgrade", "head")
        self.assertIn("covers_json", self._columns())

    def test_downgrade_refuses_while_a_mark_has_covers(self):
        self._insert('{"copy_hash": "h", "check_id": "c"}')
        refused = self._run("downgrade", DOWN_REVISION)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("covers", refused.stderr)
        self.assertIn("covers_json", self._columns())

    def test_downgrade_keeps_marks_that_cover_nothing(self):
        # The migration's own foreign-key check runs over the whole database: give the mark real parents.
        with sqlite3.connect(self.database) as connection:
            connection.execute("INSERT INTO workspaces (id, name, default_currency, created_at, lifecycle,"
                               " budget_currency) VALUES ('ws_acme', 'Acme Charge', 'USD', '2026-12-20', 'active', 'USD')")
            connection.execute("INSERT INTO marketing_projects (id, workspace_id, revision, state, source_text,"
                               " created_at, updated_at) VALUES ('mp_1', 'ws_acme', 1, 'draft', '', '2026-12-20',"
                               " '2026-12-20')")
        self._insert(None)
        self._alembic("downgrade", DOWN_REVISION)
        self.assertEqual(self._query("SELECT COUNT(*) FROM marketing_ad_qc_marks")[0][0], 1)
