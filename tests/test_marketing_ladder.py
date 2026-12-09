"""Ladder rules (#318, ADR 0020): how each round is judged and what three rounds are estimated to cost."""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

from app.marketing import ladder
from app.marketing.workflow_contracts import EvaluationProtocol

#: ladder.estimate(2, Decimal("40"), 7, adds_to_cart_tracked=True)["rounds"]; Tasks 3.2 and 3.3 assert it too.
ROUNDS = [
    {"ordinal": 1, "compares": "claims", "groups": 2, "metric": "cost_per_add_to_cart",
     "attribution_window": "1d_click", "budget": "400.00", "days_to_result": 10},
    {"ordinal": 2, "compares": "expressions", "groups": 4, "metric": "cost_per_add_to_cart",
     "attribution_window": "1d_click", "budget": "800.00", "days_to_result": 10},
    {"ordinal": 3, "compares": "elements", "groups": 3, "metric": "cpa",
     "attribution_window": "7d_click_1d_view", "budget": "2400.00", "days_to_result": 16}]
V1 = EvaluationProtocol().model_dump(mode="json")


class LadderRulesTests(unittest.TestCase):
    def test_only_a_test_project_with_ladder_json_is_a_ladder(self):
        for flow, ladder_json, expected in (("ads_test", {"version": 1}, True), ("ads_test", None, False),
                                            ("plan_first", {"version": 1}, False)):
            self.assertIs(ladder.is_ladder(SimpleNamespace(flow=flow, ladder_json=ladder_json)), expected)

    def test_claims_and_expressions_rounds_judge_adds_by_one_day_click(self):
        for stage in ("screen_angles", "match_expressions"):
            adds = ladder.round_rules(stage, adds_to_cart_tracked=True, target_cost=Decimal("40"))
            ctr = ladder.round_rules(stage, adds_to_cart_tracked=False, target_cost=Decimal("40"))
            self.assertEqual([(r.metric, r.threshold, r.attribution_window) for r in (adds, ctr)],
                             [("cost_per_add_to_cart", Decimal("10"), "1d_click"), ("ctr", Decimal("0.01"), "1d_click")])
            self.assertEqual(adds.protocol.model_dump(mode="json"), {**V1, "attribution_lag_days": 2, "min_adds_to_cart": 20})
            self.assertEqual(ctr.protocol.model_dump(mode="json"), {**V1, "attribution_lag_days": 2})

    def test_the_elements_round_judges_orders_as_before(self):
        for tracked in (True, False):
            rules = ladder.round_rules("optimize_elements", adds_to_cart_tracked=tracked, target_cost=Decimal("40"))
            self.assertEqual((rules.metric, rules.threshold, rules.attribution_window),
                             ("cpa", Decimal("40"), "7d_click_1d_view"))
            self.assertEqual(rules.protocol.model_dump(mode="json"), V1)
        with self.assertRaises(ValueError):
            ladder.round_rules("confirm_combination", adds_to_cart_tracked=True, target_cost=Decimal("40"))

    def test_three_rounds_are_estimated_at_four_adds_an_order(self):
        self.assertEqual(ladder.estimate(2, Decimal("40"), 7, adds_to_cart_tracked=True),
                         {"cost_per_add_to_cart": "10.00", "rounds": ROUNDS, "media_budget": "3600.00"})

    def test_the_add_cost_is_not_rounded_before_it_is_multiplied(self):
        estimate = ladder.estimate(3, Decimal("10.01"), 14, adds_to_cart_tracked=False)
        self.assertEqual((estimate["cost_per_add_to_cart"], estimate["media_budget"]), ("2.50", "950.95"))
        self.assertEqual([(r["metric"], r["budget"], r["days_to_result"]) for r in estimate["rounds"]],
                         [("ctr", "150.15", 17), ("ctr", "200.20", 17), ("cpa", "600.60", 23)])

    def test_by_orders_reads_the_frozen_metric(self):
        for metric, expected in (("cpa", True), ("cost_per_add_to_cart", False), ("ctr", False)):
            self.assertIs(ladder.by_orders({"plan": {"rules": {"business_metric": metric}}}), expected)


class LadderMigrationDowngradeTests(unittest.TestCase):
    """Dropping ``ladder_json`` would turn ladder tests into tests of kept ads, so downgrade refuses."""
    ROOT = Path(__file__).resolve().parents[1]

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="marketai-ladder-migration-")
        self.addCleanup(self.temp.cleanup)
        self.database = f"{self.temp.name}/migration.db"
        self.environment = {**os.environ, "MARKETAI_DATABASE_URL": f"sqlite:///{self.database}",
                            "MARKETAI_DATA_DIR": f"{self.temp.name}/data"}
        upgraded = self.alembic("upgrade", "head")
        self.assertEqual(upgraded.returncode, 0, upgraded.stderr)

    def alembic(self, *arguments):
        return subprocess.run([sys.executable, "-m", "alembic", *arguments], cwd=self.ROOT, env=self.environment,
                              capture_output=True, text=True, check=False)

    def columns(self):
        with sqlite3.connect(self.database) as connection:
            return {row[1] for row in connection.execute("PRAGMA table_info(marketing_projects)")}

    def insert(self, connection, project_id, flow, source=None, ladder_json=None):
        connection.execute("INSERT INTO marketing_projects (id, workspace_id, revision, state, source_text, flow,"
                           " source_project_id, ladder_json, created_at, updated_at) VALUES (?, 'ws_1', 1, 'ideas_ready',"
                           " 'Acme Charge', ?, ?, ?, '2026-12-09', '2026-12-09')",
                           (project_id, flow, source, ladder_json))

    def test_downgrade_without_ladders_drops_the_column(self):
        downgraded = self.alembic("downgrade", "zzx315a1b2c3")
        self.assertEqual(downgraded.returncode, 0, downgraded.stderr)
        self.assertNotIn("ladder_json", self.columns())

    def test_downgrade_refuses_while_a_ladder_exists(self):
        with sqlite3.connect(self.database) as connection:
            self.insert(connection, "mp_1", "ads_first")
            self.insert(connection, "mp_2", "ads_test", "mp_1", '{"version": 1}')
        downgraded = self.alembic("downgrade", "zzx315a1b2c3")
        self.assertNotEqual(downgraded.returncode, 0)
        self.assertIn("ladder tests exist", downgraded.stderr)
        self.assertIn("ladder_json", self.columns())

    def test_only_a_test_project_may_be_a_ladder(self):
        with sqlite3.connect(self.database) as connection:
            with self.assertRaises(sqlite3.IntegrityError):
                self.insert(connection, "mp_1", "ads_first", ladder_json='{"version": 1}')
