"""Ladder rules (#318, ADR 0020): how each round is judged and what three rounds are estimated to cost."""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

from app.marketing import ad_test_plans, export_text, ladder, languages
from app.marketing.ad_tests_contracts import MarketingLadderAnswers
from app.marketing.service import digest
from app.marketing.workflow_contracts import EvaluationProtocol
from tests.test_marketing_test_quote import ANSWERS, conditions, ideas_row, kept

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

#: digest(build_plan(ideas_row(language), kept(*ads), ANSWERS, conditions()).model_dump(mode="json")), on main cf412c9.
BUILT_BEFORE_L3 = {
    ("en-US", ("c1", "c3")): "38b049325f71ed2e2c1b7efc5c3c6d5aa483311483620bb766c69292600f4f11",
    ("en-US", ("c1", "c2")): "06da905c276cfb22037710a61a9e54a029b6f4d372dbda341c0e8d09a61fb6bd",
    ("en-US", ("c1",)): "a1e0aa4318a4636d75b7b4f8d63239c582cb6d3706a251efa72d81cb46fe7982",
    ("zh-CN", ("c1", "c3")): "3705bfc94d7b08bfd117c6e31d2a9c8b7b782756ec9b6e3d5b37420c78fa5d79",
    ("zh-CN", ("c1", "c2")): "e137d07ff77484514bed8c1b6690b4a516eac8f3c0f70a984d10afb24a8b6e88",
    ("zh-CN", ("c1",)): "ef59c2c83ca6dcdd803a8bf8826388643a0455e38aac734033e143e192004ea5"}


def claims_plan(ads, *, tracked=True, language="en-US"):
    answers = MarketingLadderAnswers(target_cost=Decimal("40"), round_budget=Decimal("400"), duration_days=7,
                                     adds_to_cart_tracked=tracked)
    rules = ladder.round_rules("screen_angles", adds_to_cart_tracked=tracked, target_cost=Decimal("40"))
    return ad_test_plans.build_claims_round_plan(ideas_row(language), kept(*ads), answers,
                                                 conditions(media_budget=Decimal("3600")), rules)


class ClaimsRoundPlanTests(unittest.TestCase):
    def test_the_step_two_plan_is_byte_for_byte_as_before(self):
        for (language, ads), expected in BUILT_BEFORE_L3.items():
            plan = ad_test_plans.build_plan(ideas_row(language), kept(*ads), ANSWERS, conditions())
            self.assertEqual(digest(plan.model_dump(mode="json")), expected, (language, ads))

    def test_one_group_per_claim_with_all_its_passed_ads(self):
        plan = claims_plan(("c1", "c2", "c3"))  # a2 is told one way only
        self.assertEqual((plan.stage, plan.comparison_kind, plan.limited_expression_coverage),
                         ("screen_angles", "whole_combinations", True))
        self.assertEqual([g.combination_ids for g in plan.groups], [["c1", "c2"], ["c3"]])
        self.assertEqual((plan.rules.business_metric, plan.rules.threshold, plan.small_round_budget, plan.media_budget),
                         ("cost_per_add_to_cart", Decimal("10"), Decimal("400"), Decimal("3600")))
        ad_test_plans.check_plan(ideas_row(), plan)

    def test_untracked_adds_give_a_ctr_plan_that_states_its_limit(self):
        plan = claims_plan(("c1", "c2", "c3"), tracked=False)
        self.assertEqual((plan.rules.business_metric, plan.rules.threshold), ("ctr", Decimal("0.01")))
        self.assertIn(ad_test_plans.LADDER_TEXT["en-US"]["ctr_limit"], plan.limitations)
        ad_test_plans.check_plan(ideas_row(), plan)

    def test_the_plan_speaks_the_ideas_language(self):
        for language, expected in (("zh-CN", True), ("en-US", False)):
            plan = claims_plan(("c1", "c2", "c3"), language=language)
            for text in (plan.question, plan.rules.business_goal, plan.rules.evidence_requirements):
                self.assertIs(bool(languages.CJK.search(text)), expected, text)

    def test_the_plan_says_nothing_of_orders_or_kept_ads(self):
        baselines = {"en-US": {True: "No baseline: each group is judged by its cost per add to cart.",
                               False: "No baseline: each group is judged by its link click-through rate."},
                     "zh-CN": {True: "没有基准：每组按每次加购成本判断。", False: "没有基准：每组按链接点击率判断。"}}
        for language in ("en-US", "zh-CN"):
            for tracked in (True, False):
                plan = claims_plan(("c1", "c3"), tracked=tracked, language=language)  # one way of telling each
                self.assertTrue(plan.limited_expression_coverage)
                dump = json.dumps(plan.model_dump(mode="json"), ensure_ascii=False)
                for word in ("达标", "每单", "留下", "kept", "cost per order", "or less", "or more", "不高于", "不低于"):
                    self.assertNotIn(word, dump, (language, tracked, word))
                self.assertEqual(plan.baseline, baselines[language][tracked])

    def test_the_goal_only_compares_the_groups(self):
        goals = {("en-US", True): "Compare the groups' cost per add to cart; this round sets no target.",
                 ("en-US", False): "Compare the groups' link click-through rate; this round sets no target.",
                 ("zh-CN", True): "比较各组的每次加购成本；这一轮不设目标。",
                 ("zh-CN", False): "比较各组的链接点击率；这一轮不设目标。"}
        for (language, tracked), goal in goals.items():
            self.assertEqual(claims_plan(("c1", "c3"), tracked=tracked, language=language).rules.business_goal, goal)

    def test_only_an_adds_round_says_the_budget_is_short_of_the_adds_a_verdict_needs(self):
        def limitations(tracked, budget):
            answers = MarketingLadderAnswers(target_cost=Decimal("40"), round_budget=budget, duration_days=7,
                                             adds_to_cart_tracked=tracked)
            rules = ladder.round_rules("screen_angles", adds_to_cart_tracked=tracked, target_cost=Decimal("40"))
            plan = ad_test_plans.build_claims_round_plan(ideas_row("en-US"), kept("c1", "c2", "c3"), answers,
                                                         conditions(media_budget=Decimal("3600")), rules)
            return plan.limitations
        tiers = ad_test_plans.LADDER_TEXT["en-US"]["tier"]
        short = [t[:40] for t in tiers.values()]
        adds = limitations(True, Decimal("100"))
        self.assertTrue(any(t.startswith(prefix) for t in adds for prefix in short), adds)
        untracked = limitations(False, Decimal("100"))
        self.assertFalse(any(t.startswith(prefix) for t in untracked for prefix in short), untracked)
        self.assertIn(ad_test_plans.LADDER_TEXT["en-US"]["ctr_limit"], untracked)


MANIFEST = {"currency": "USD", "attribution_window": "7d_click_1d_view", "execution_mode": "byok",
            "account_timezone": "UTC", "start_date": "2026-12-10", "end_date": "2026-12-16",
            "snapshot": {"currency": "USD", "attribution_window": "7d_click_1d_view"}}
#: digest(export_text.readme(MANIFEST, language)), on main cf412c9.
README_BEFORE_L3 = {"en": "88747221871381ebbeecef4337438246fcf59b73be821d82151a4043fed801c0",
                    "zh-CN": "e68a1e863482a51b0a315b03852d0bf5250c85c0c7e6095f299373709370bc89"}
CLAIMS = {"compares": "claims", "groups": 2, "metric": "cost_per_add_to_cart", "attribution_window": "1d_click"}
ADDS_MANIFEST = {**MANIFEST, "attribution_window": "1d_click", "ladder": CLAIMS}


class LadderPackageTextTests(unittest.TestCase):
    def test_a_package_without_ladder_terms_reads_as_before(self):
        for language, expected in README_BEFORE_L3.items():
            self.assertEqual(digest(export_text.readme(MANIFEST, language)), expected, language)
        self.assertEqual(export_text.metrics_template_columns(MANIFEST), export_text.METRICS_TEMPLATE_COLUMNS)

    def test_a_claims_round_says_one_ad_set_each_the_same_budget_no_campaign_budget_and_its_attribution(self):
        readme = {language: export_text.readme(ADDS_MANIFEST, language) for language in ("en", "zh-CN")}
        for language, text in (("en", "create one ad set per group in Meta (2 ad sets), each with the same budget"),
                               ("en", "Don't use campaign budget optimization (Advantage+ campaign budget)"),
                               ("en", "Set the attribution setting to 1-day click in Meta for this round"),
                               ("en", "Add the Adds to cart column"),
                               ("zh-CN", "每组在 Meta 里建一个广告组（共 2 个），各自设相同的预算"),
                               ("zh-CN", "不要用广告系列预算优化（Advantage+ 自动分配）"),
                               ("zh-CN", "把归因设置改成点击后 1 天"), ("zh-CN", "加入购物车次数")):
            self.assertIn(text, readme[language])
        self.assertEqual(export_text.metrics_template_columns(ADDS_MANIFEST),
                         [*export_text.METRICS_TEMPLATE_COLUMNS, "adds_to_cart"])

    def test_a_ctr_round_needs_no_adds_column(self):
        manifest = {**ADDS_MANIFEST, "ladder": {**CLAIMS, "metric": "ctr"}}
        for language in ("en", "zh-CN"):
            self.assertNotIn("Adds to cart" if language == "en" else "加入购物车次数", export_text.readme(manifest, language))
        self.assertEqual(export_text.metrics_template_columns(manifest), export_text.METRICS_TEMPLATE_COLUMNS)

    def test_package_terms_of_a_frozen_round(self):
        snapshot = {"plan": {"stage": "screen_angles", "groups": [{}, {}], "rules": {"business_metric": "ctr"}},
                    "attribution_window": "1d_click"}
        self.assertEqual(ladder.package_terms(snapshot), {**CLAIMS, "metric": "ctr"})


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

    def test_downgrade_succeeds_with_only_step_two_tests_made_through_the_models(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import Session
        from app.adapters.persistence.models import WorkspaceRecord
        from app.marketing.models import MarketingProjectRecord
        engine = create_engine(f"sqlite:///{self.database}")
        with Session(engine) as session:
            session.add(WorkspaceRecord(id="ws_1", name="Acme Charge"))
            session.flush()
            session.add(MarketingProjectRecord(id="mp_1", workspace_id="ws_1", source_text="Acme Charge", flow="ads_first"))
            session.flush()
            session.add(MarketingProjectRecord(id="mp_2", workspace_id="ws_1", source_text="Acme Charge", flow="ads_test",
                                               source_project_id="mp_1", ladder_json=None))
            session.commit()
        engine.dispose()
        with sqlite3.connect(self.database) as connection:
            self.assertEqual(connection.execute("SELECT ladder_json IS NULL FROM marketing_projects WHERE id = 'mp_2'")
                             .fetchone(), (1,))
        downgraded = self.alembic("downgrade", "zzx315a1b2c3")
        self.assertEqual(downgraded.returncode, 0, downgraded.stderr)

    def test_only_a_test_project_may_be_a_ladder(self):
        with sqlite3.connect(self.database) as connection:
            with self.assertRaises(sqlite3.IntegrityError):
                self.insert(connection, "mp_1", "ads_first", ladder_json='{"version": 1}')
