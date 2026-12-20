"""The automatic check of an image made after a cost confirmation (#381, ADR 0020 "补充").

This file starts with the check order: the append-only row that records what the user agreed to pay for one
automatic check, so the Worker can admit the check on that authority. Later slices add to it.
"""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, new_id, utcnow
from app.generation.models import RunItemRecord
from app.marketing import ideas
from app.marketing.models import MarketingImageCheckOrderRecord
from tests.test_marketing_ideas import MarketingIdeasFixtures

ROOT = Path(__file__).resolve().parents[1]
REVISION, DOWN_REVISION = "zzzd381a1b2c3", "zzzc380a1b2c3"


class ImageCheckOrderTableTests(MarketingIdeasFixtures):
    def planted_run(self):
        """A project with one image, and the id of the run that made it."""
        with tenant_session(self.context) as session:
            project = ideas.create_ideas_project(session, self.context, product_id=self.product(),
                                                 source_text="Schedule charging from the Acme Charge app.",
                                                 market="United States", ad_language="en-US")
            project_id = project.id
        version_id = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            item_id = session.get(AssetVersionRecord, version_id).producing_run_item_id
            return project_id, session.get(RunItemRecord, item_id).generation_run_id

    @staticmethod
    def order(project_id, run_id, **overrides):
        fields = dict(id=new_id("mico"), workspace_id=None, project_id=project_id, generation_run_id=run_id,
                      execution_mode="byok", quantity=1, provider="openai", model="gpt-5.5-mini",
                      unit_maximum="0.10", maximum_cost="0.10", quote_hash="q" * 64, actor_id="u1",
                      created_at=utcnow())
        fields.update(overrides)
        return MarketingImageCheckOrderRecord(**fields)

    def add(self, session, project_id, run_id, **overrides):
        record = self.order(project_id, run_id, **overrides)
        record.workspace_id = self.context.workspace_id
        session.add(record)
        session.flush()
        return record

    def test_an_order_is_written_and_read_back(self):
        project_id, run_id = self.planted_run()
        with tenant_session(self.context) as session:
            self.add(session, project_id, run_id, quantity=3, unit_maximum="0.10", maximum_cost="0.30")
        with tenant_session(self.context) as session:
            row = session.scalars(select(MarketingImageCheckOrderRecord).where(
                MarketingImageCheckOrderRecord.generation_run_id == run_id)).one()
            self.assertEqual((row.project_id, row.quantity, row.unit_maximum, row.maximum_cost, row.execution_mode),
                             (project_id, 3, "0.10", "0.30", "byok"))

    def test_a_run_has_one_order(self):
        project_id, run_id = self.planted_run()
        with tenant_session(self.context) as session:
            self.add(session, project_id, run_id)
        with self.assertRaises(IntegrityError):
            with tenant_session(self.context) as session:
                self.add(session, project_id, run_id)

    def test_an_order_for_no_checks_is_refused(self):
        project_id, run_id = self.planted_run()
        with self.assertRaises(IntegrityError):
            with tenant_session(self.context) as session:
                self.add(session, project_id, run_id, quantity=0)


class ImageCheckOrderMigrationTests(unittest.TestCase):
    """Dropping the orders would lose what the user agreed to pay for: downgrade refuses while one exists."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="marketai-check-orders-migration-")
        self.addCleanup(self.temp.cleanup)
        self.database = f"{self.temp.name}/migration.db"
        self.environment = {**os.environ, "MARKETAI_DATABASE_URL": f"sqlite:///{self.database}",
                            "MARKETAI_DATA_DIR": f"{self.temp.name}/data"}
        upgraded = self.alembic("upgrade", "head")
        self.assertEqual(upgraded.returncode, 0, upgraded.stderr)

    def alembic(self, *arguments):
        return subprocess.run([sys.executable, "-m", "alembic", *arguments], cwd=ROOT, env=self.environment,
                              capture_output=True, text=True, check=False)

    def tables(self):
        with sqlite3.connect(self.database) as connection:
            return {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}

    def insert(self):
        # Raw sqlite3 leaves foreign keys off: only the guard under test matters.
        with sqlite3.connect(self.database) as connection:
            connection.execute(
                "INSERT INTO marketing_image_check_orders (id, workspace_id, project_id, generation_run_id,"
                " execution_mode, quantity, provider, model, unit_maximum, maximum_cost, quote_hash, actor_id,"
                " created_at) VALUES ('mico_1', 'ws_1', 'mp_1', 'gr_1', 'byok', 1, 'openai', 'gpt-5.5-mini',"
                " '0.10', '0.10', 'q', 'u1', '2026-12-21')")

    def test_downgrade_without_orders_drops_the_table(self):
        self.assertIn("marketing_image_check_orders", self.tables())
        downgraded = self.alembic("downgrade", DOWN_REVISION)
        self.assertEqual(downgraded.returncode, 0, downgraded.stderr)
        self.assertNotIn("marketing_image_check_orders", self.tables())

    def test_downgrade_refuses_while_an_order_exists(self):
        self.insert()
        downgraded = self.alembic("downgrade", DOWN_REVISION)
        self.assertNotEqual(downgraded.returncode, 0)
        self.assertIn("image check orders exist", downgraded.stderr)
        self.assertIn("marketing_image_check_orders", self.tables())
