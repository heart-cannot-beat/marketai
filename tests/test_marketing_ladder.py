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

from app.marketing import ad_test_plans, evaluation, export_text, ladder, languages
from app.marketing.ad_tests_contracts import MarketingLadderAnswers
from app.marketing.service import digest
from app.marketing.workflow_contracts import EvaluationProtocol
from tests.test_marketing_adds_to_cart import adds_inputs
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

#: digest(claims_plan(ads, tracked=..., language=...).model_dump(mode="json")), on the branch before L5 (33cae4d).
CLAIMS_BEFORE_L5 = {
    ("en-US", True, ("c1", "c3")): "ba38e7cfb684ffd4208c6c4a6ff5af817effa165dd46d9278d233ff81e872463",
    ("en-US", True, ("c1", "c2", "c3")): "33c2b1e364ca77206aa57a5e2e2c072f0651eba19766bb8454148f848dc98cc2",
    ("en-US", False, ("c1", "c3")): "0fcbc9aa6e975b0a6038da28d3608bac56f8bdd8a044005e2ae127f727a95d02",
    ("en-US", False, ("c1", "c2", "c3")): "60494ff3b5361fc0b7fa8fee2810d97ee5610111020881431a09060b53b92f37",
    ("zh-CN", True, ("c1", "c3")): "09592d2ec43f2ad87af6ece616ca492e07bcff0f0559d8c722c4348eaed105c8",
    ("zh-CN", True, ("c1", "c2", "c3")): "ea478a2d34a738cbbeb41779bac91671dc5b03351c9b113cde810615ad882467",
    ("zh-CN", False, ("c1", "c3")): "28ac62a4050d7ae1918244e7113895ea62601a6c31c3f1918b79f2c8336858f4",
    ("zh-CN", False, ("c1", "c2", "c3")): "9cb6994851fbdfe5d40174e4ae0101a3aab9b1f15e04b0eabf730f066e94fae3"}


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


ELEMENT_WORDS = {"en-US": {"scene": ("Scene (background)", "driveway", "garage"), "headline": ("Headline", "Charge on the go", "One brick")},
                 "zh-CN": {"scene": ("场景（背景）", "车道", "车库"), "headline": ("标题", "Charge on the go", "One brick")}}


def ladder_row(language="en-US"):
    """The ideas row with, of the first claim's first way of telling (c1), versions that change one element."""
    row = ideas_row(language)
    combos = row.ideas_json["combinations"]
    c1 = next(c for c in combos if c["id"] == "c1")
    for cid, elements, headline in (("c1s1", {"scene": ELEMENT_WORDS[language]["scene"][1]}, None),
                                    ("c1s2", {"scene": ELEMENT_WORDS[language]["scene"][2]}, None),
                                    ("c1h1", {"headline": ELEMENT_WORDS[language]["headline"][1]},
                                     ELEMENT_WORDS[language]["headline"][1]),
                                    ("c1h2", {"headline": ELEMENT_WORDS[language]["headline"][2]},
                                     ELEMENT_WORDS[language]["headline"][2])):
        combos.append({**c1, "id": cid, "elements": elements, **({"headline": headline} if headline else {})})
    return row


def ladder_plan(stage, ads, *, tracked=True, language="en-US", budget="400", element=None, items=None, row=None):
    answers = MarketingLadderAnswers(target_cost=Decimal("40"), round_budget=Decimal(budget), duration_days=7,
                                     adds_to_cart_tracked=tracked)
    rules = ladder.round_rules(stage, adds_to_cart_tracked=tracked, target_cost=Decimal("40"))
    row = row or ladder_row(language)
    ads = kept(*(("c1",) * len(ads) if element else ads))  # a version is another passed ad of c1
    doc = ad_test_plans.Ideas.model_validate(row.ideas_json)
    if items is None:
        kind = {"screen_angles": "claims", "match_expressions": "expressions"}[stage]
        items = ad_test_plans.subjects(doc, ads, kind)
    unit = Decimal("40") if stage == "optimize_elements" else Decimal("10")
    return ad_test_plans.build_ladder_plan(row, ads, items, stage, answers, conditions(media_budget=Decimal("3600")),
                                           rules, unit_cost=unit, element=element)


def version_items(*cids):
    """The original (c1) first, then one version per combination id, built by hand as the caller will."""
    return [{"kind": "ad", "title": "caller title", "angle_id": "a1", "expression_id": "e1", "combination_ids": [cid],
             "asset_version_ids": [f"av_{n}"]} for n, cid in enumerate(("c1", *cids), 1)]


class LadderPlanTests(unittest.TestCase):
    def test_the_claims_round_plan_is_unchanged(self):
        for (language, tracked, ads), expected in CLAIMS_BEFORE_L5.items():
            plan = claims_plan(ads, tracked=tracked, language=language)
            self.assertEqual(digest(plan.model_dump(mode="json")), expected, (language, tracked, ads))
            self.assertEqual(plan.model_dump(), ladder_plan("screen_angles", ads, tracked=tracked, language=language).model_dump())

    def test_a_ways_of_telling_round(self):
        for language, question, group in (
                ("en-US", 'Which of these 2 ways of telling "One charger replaces three" gets adds to cart at the lowest cost?',
                 "The passed ads that tell the claim this way."),
                ("zh-CN", "主张“一个充电器顶三个”的这 2 种讲法里，哪种的每次加购成本最低？", "用这种讲法讲这个主张、通过质检的广告。")):
            plan = ladder_plan("match_expressions", ("c1", "c1", "c2", "c2"), language=language)
            self.assertEqual((plan.stage, plan.comparison_kind, plan.conclusion_scope, plan.executions_per_combination),
                             ("match_expressions", "whole_combinations", "combination", 1))
            self.assertEqual(plan.rules.business_metric, "cost_per_add_to_cart")
            self.assertEqual(plan.question, question)
            self.assertEqual([g.name for g in plan.groups], [f"讲法 e{n}" if language == "zh-CN" else f"Telling e{n}" for n in (1, 2)])
            self.assertEqual([g.rationale for g in plan.groups], [group, group])
            self.assertFalse(plan.limited_expression_coverage)
            ad_test_plans.check_plan(ladder_row(language), plan)

    def test_a_way_of_telling_with_one_image_is_a_stated_limit(self):
        for language, name, line in (
                ("en-US", "Telling e2", 'The way of telling "Telling e2" has one passed image only; a result may come from that image rather than the way of telling.'),
                ("zh-CN", "讲法 e2", "讲法“讲法 e2”只有一张通过质检的图，结果可能只是这一张图的原因，不一定是讲法的原因。")):
            plan = ladder_plan("match_expressions", ("c1", "c1", "c2"), language=language)
            self.assertIn(line, plan.limitations)
            self.assertEqual(len([t for t in plan.limitations if "one passed image" in t or "只有一张" in t]), 1)
            both = ladder_plan("match_expressions", ("c1", "c1", "c2", "c2"), language=language)
            self.assertNotIn(line, both.limitations)

    def test_an_elements_round_changes_one_element(self):
        for language, original, scope in (("en-US", "Original", "The result says what changing the Scene (background) did for these ads only."),
                                          ("zh-CN", "原样", "结论只说明换场景（背景）对这几张广告的作用。")):
            label, first, second = ELEMENT_WORDS[language]["scene"]
            colon = ": " if language == "en-US" else "："
            plan = ladder_plan("optimize_elements", ("c1", "c1s1", "c1s2"), language=language, element="scene",
                               items=version_items("c1s1", "c1s2"))
            self.assertEqual((plan.stage, plan.comparison_kind, plan.conclusion_scope, plan.executions_per_combination),
                             ("optimize_elements", "specific_factor", "specific_factor", 1))
            self.assertEqual(plan.changed, [label])
            self.assertEqual((plan.rules.business_metric, plan.rules.threshold), ("cpa", Decimal("40")))
            self.assertEqual([g.name for g in plan.groups], [original, f"{label}{colon}{first}", f"{label}{colon}{second}"])
            self.assertIn(scope, plan.limitations)
            self.assertIn(label, plan.question)
            self.assertIs(bool(languages.CJK.search(plan.question)), language == "zh-CN")
            if language == "en-US":  # the image brief checks want English element values; the group name shows them as stored
                ad_test_plans.check_plan(ladder_row(language), plan)

    def test_a_headline_round_lets_the_copy_follow(self):
        for language, allowed in (("en-US", "The headline given to Meta follows the headline on the image"),
                                  ("zh-CN", "给 Meta 的标题跟着图上的标题变")):
            headline = ladder_plan("optimize_elements", ("c1", "c1h1", "c1h2"), language=language, element="headline",
                                   items=version_items("c1h1", "c1h2"))
            self.assertEqual(headline.allowed_changes, [allowed])
            scene = ladder_plan("optimize_elements", ("c1", "c1s1", "c1s2"), language=language, element="scene",
                                items=version_items("c1s1", "c1s2"))
            self.assertEqual(scene.allowed_changes, [])

    def test_a_short_budget_names_the_unit_and_the_subject(self):
        ways = ladder_plan("match_expressions", ("c1", "c1", "c2", "c2"), budget="100")
        self.assertTrue(any("about 5 adds to cart per way of telling" in t for t in ways.limitations), ways.limitations)
        ways_zh = ladder_plan("match_expressions", ("c1", "c1", "c2", "c2"), budget="100", language="zh-CN")
        self.assertTrue(any("每种讲法约能带来 5 次加购" in t for t in ways_zh.limitations), ways_zh.limitations)
        for language, phrase in (("en-US", "orders per version"), ("zh-CN", "每个版本约能带来")):
            elements = ladder_plan("optimize_elements", ("c1", "c1s1", "c1s2"), budget="100", language=language,
                                   element="scene", items=version_items("c1s1", "c1s2"))
            self.assertTrue(any(phrase in t for t in elements.limitations), elements.limitations)

    def test_an_untracked_ways_round_is_judged_by_clicks_and_says_so(self):
        plan = ladder_plan("match_expressions", ("c1", "c1", "c2", "c2"), tracked=False)
        self.assertEqual(plan.rules.business_metric, "ctr")
        self.assertIn(ad_test_plans.LADDER_TEXT["en-US"]["expressions"]["ctr_limit"], plan.limitations)
        self.assertIn("link click-through rate", plan.question)

    def test_a_round_that_is_not_a_ladder_stage_or_has_no_such_element_is_refused(self):
        with self.assertRaises(ValueError):
            ladder_plan("confirm_combination", ("c1",), items=[])
        with self.assertRaises(ValueError):
            ladder_plan("optimize_elements", ("c1", "c1s1"), element="colour", items=version_items("c1s1"))

    def test_both_languages_have_the_same_keys(self):
        def keys(node):
            return {k: keys(v) for k, v in node.items()} if isinstance(node, dict) else None
        self.assertEqual(keys(ad_test_plans.LADDER_TEXT["en-US"]), keys(ad_test_plans.LADDER_TEXT["zh-CN"]))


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


def group(gid, status, estimate=None, low=None, high=None, *, spend="100", adds=None, purchases="0", reasons=(),
          clicks=0, impressions=0):
    """One group of an evaluation result, made by hand."""
    return {"id": f"group:{gid}", "kind": "group", "label": gid.upper(), "entry_ids": [], "business_status": status,
            "estimate": estimate, "interval_low": low, "interval_high": high, "reason_codes": list(reasons),
            "totals": {"spend": spend, "purchases": purchases, "clicks": clicks, "impressions": impressions,
                       **({"adds_to_cart": adds} if adds is not None else {})}}


def judged(metric, relative_status, groups, relative=(), *, protocol=None):
    """ladder.outcomes of a mature evaluation made by hand; the protocol asks for 20 adds or orders."""
    ids = [g["id"].removeprefix("group:") for g in groups]
    inputs = {"entries": [], "snapshot": {
        "protocol": {"min_purchases": 20, "min_adds_to_cart": 20, "max_spend_ratio": "2",
                     "allocation": "equal_budget", **(protocol or {})},
        "plan": {"groups": [{"id": gid, "combination_ids": [f"c_{gid}"]} for gid in ids]}}}
    return ladder.outcomes(inputs, {"mature": True, "metric": metric, "relative_status": relative_status,
                                    "relative_group_ids": [f"group:{gid}" for gid in relative],
                                    "limitations": ["Intervals are approximate."], "results": groups})


def picked(found, *keys):
    return [tuple(g[k] for k in ("id", *keys)) for g in found["groups"]]


class LadderOutcomeTests(unittest.TestCase):
    def test_a_group_separated_by_adds_wins_and_a_wholly_worse_one_loses(self):
        inputs = adds_inputs()
        found = ladder.outcomes(inputs, evaluation.evaluate_snapshot(inputs))
        self.assertEqual((found["result"], found["relative_status"], found["why_not_separated"], found["top_two"]),
                         ("winner", "separated_under_observed_conditions", None, ["g1"]))
        self.assertEqual(picked(found, "outcome", "goal", "spend", "adds_to_cart", "purchases", "estimate",
                                "interval_low", "interval_high", "remaining"),
                         [("g1", "won", None, "182.00", "280", None, "0.650000000000", "0.542857142857",
                           "0.750000000000", 0),
                          ("g2", "lost", None, "273.00", "84", None, "3.250000000000", "2.750000000000",
                           "3.750000000000", 0)])
        self.assertEqual(found["groups"][0]["ads"], [
            {"asset_version_id": v, "spend": "91.00", "adds_to_cart": "140", "purchases": None,
             "estimate": "0.650000000000"} for v in ("v0", "v1")])

    def test_an_immature_evaluation_has_no_outcome(self):
        inputs = {**adds_inputs(), "mature": False}
        self.assertIsNone(ladder.outcomes(inputs, evaluation.evaluate_snapshot(inputs)))

    def test_overlapping_groups_retry_later_and_a_wholly_worse_one_loses(self):
        found = judged("cost_per_add_to_cart", "no_clear_difference", [
            group("a", "passes", "2.0", "1.5", "2.6", adds="50"), group("b", "passes", "2.4", "1.8", "3.0", adds="42"),
            group("c", "passes", "5.0", "4.0", "6.0", adds="20")])
        self.assertEqual((found["result"], found["why_not_separated"], found["top_two"], found["limitations"]),
                         ("no_conclusion", "overlapping", ["a", "b"], ["Intervals are approximate."]))
        self.assertEqual(picked(found, "outcome", "combination_ids"),
                         [("a", "retry_later", ["c_a"]), ("b", "retry_later", ["c_b"]), ("c", "lost", ["c_c"])])
        unbounded = judged("cost_per_add_to_cart", "no_clear_difference", [
            group("a", "passes", "2.0", "1.5", None, adds="50"), group("c", "passes", "5.0", "4.0", "6.0", adds="20")])
        self.assertEqual(picked(unbounded, "outcome"), [("a", "retry_later"), ("c", "retry_later")])

    def test_a_lost_group_never_makes_the_top_two(self):
        found = judged("cost_per_add_to_cart", "no_clear_difference", [
            group("a", "passes", "2.0", "1.5", "2.6", adds="50"), group("b", "passes", "5.0", "1.0", "10.0", adds="30"),
            group("c", "passes", "3.0", "2.7", "3.5", adds="40")])
        self.assertEqual(picked(found, "outcome"), [("a", "retry_later"), ("b", "retry_later"), ("c", "lost")])
        self.assertEqual(found["top_two"], ["a", "b"])
        latest = judged_round(1, "claims", found["result"], top_two=found["top_two"])
        self.assertIn("rerun_top_two", ladder.next_steps(latest)[0])

    SHORT = (group("b", "insufficient", spend="100", adds="10", reasons=["insufficient_adds_to_cart"]),
             group("c", "insufficient", spend="100", adds="5", reasons=["insufficient_adds_to_cart"]),
             group("d", "insufficient", spend="100", adds="0", reasons=["insufficient_adds_to_cart"]))

    def test_groups_short_of_data_rank_after_estimated_ones_by_their_raw_numbers(self):  # L5 ruling 2
        found = judged("cost_per_add_to_cart", "insufficient", [
            group("a", "passes", "2.0", "1.5", "2.6", adds="50"), *self.SHORT])
        self.assertEqual(picked(found, "outcome"), [("a", "retry_later"), ("b", "not_yet"), ("c", "not_yet"),
                                                    ("d", "not_yet")])
        self.assertEqual(found["top_two"], ["a", "b"])

    def test_a_round_where_every_group_is_short_still_has_a_top_two(self):
        found = judged("cost_per_add_to_cart", "insufficient", list(self.SHORT))
        self.assertEqual((found["result"], found["top_two"]), ("no_conclusion", ["b", "c"]))
        latest = judged_round(1, "claims", found["result"], top_two=found["top_two"])
        self.assertEqual(ladder.next_steps(latest), (["rerun_top_two", "new_claims", "end"], None))

    def test_a_ctr_round_ranks_groups_short_of_data_by_clicks_over_impressions(self):
        found = judged("ctr", "insufficient", [
            group("a", "insufficient", clicks=30, impressions=1000, reasons=["insufficient_clicks"]),
            group("b", "insufficient", clicks=50, impressions=1000, reasons=["insufficient_clicks"]),
            group("c", "insufficient", reasons=["no_impressions"])])
        self.assertEqual(found["top_two"], ["b", "a"])
        orders = judged("cpa", "insufficient", [
            group("a", "insufficient", spend="300", purchases="6"), group("b", "insufficient", spend="200", purchases="5"),
            group("c", "insufficient", spend="100", purchases="0")])
        self.assertEqual(orders["top_two"], ["b", "a"])

    def test_a_group_is_lost_when_only_the_two_compared_bounds_are_known(self):
        found = judged("cost_per_add_to_cart", "no_clear_difference", [
            group("a", "passes", "2.0", "1.5", "2.6", adds="50"), group("c", "passes", "4.0", "4.0", None, adds="20")])
        self.assertEqual(picked(found, "outcome"), [("a", "retry_later"), ("c", "lost")])
        ctr = judged("ctr", "no_clear_difference", [
            group("a", "passes", "0.030", "0.025", "0.035"), group("c", "passes", "0.012", None, "0.016")])
        self.assertEqual(picked(ctr, "outcome"), [("a", "retry_later"), ("c", "lost")])

    def test_a_group_short_of_adds_is_not_yet_and_says_how_many_are_missing(self):
        found = judged("cost_per_add_to_cart", "insufficient", [
            group("a", "insufficient", adds="12", reasons=["insufficient_adds_to_cart"]),
            group("b", "passes", "2.0", "1.5", "2.6", adds="50"), group("c", "passes", "3.0", "2.7", "3.5", adds="33")])
        self.assertEqual(picked(found, "outcome", "remaining", "estimate"),
                         [("a", "not_yet", 8, None), ("b", "retry_later", 0, "2.0"), ("c", "retry_later", 0, "3.0")])
        self.assertEqual((found["result"], found["why_not_separated"], found["top_two"]),
                         ("no_conclusion", "short_of_data", ["b", "c"]))

    def test_why_groups_with_enough_data_were_not_compared(self):
        def why(a, b, **kw):
            return judged("cost_per_add_to_cart", "insufficient", [a, b], **kw)
        uneven = why(group("a", "passes", "2.0", "1.5", "2.6", spend="400", adds="200"),
                     group("b", "passes", "2.0", "1.5", "2.6", spend="100", adds="20"))
        self.assertEqual((uneven["why_not_separated"], [g["outcome"] for g in uneven["groups"]]),
                         ("uneven_spend", ["retry_later", "retry_later"]))
        unsteady = why(group("a", "uncertain", adds="50", reasons=["degenerate_daily_uncertainty"]),
                       group("b", "passes", "2.0", "1.5", "2.6", adds="50"))
        self.assertEqual(unsteady["why_not_separated"], "unsteady_daily_numbers")
        observational = why(group("a", "passes", "2.0", "1.5", "2.6", adds="50"),
                            group("b", "passes", "2.0", "1.5", "2.6", adds="50"),
                            protocol={"allocation": "observational"})
        self.assertEqual(observational["why_not_separated"], "observational")

    def test_a_ctr_round_ranks_the_higher_rate_first(self):
        found = judged("ctr", "separated_under_observed_conditions", [
            group("a", "passes", "0.016", "0.012", "0.020"), group("b", "passes", "0.030", "0.025", "0.035"),
            group("c", "passes", "0.012", "0.008", "0.016")], relative=["b"])
        self.assertEqual(picked(found, "outcome", "remaining", "adds_to_cart"),
                         [("a", "lost", None, None), ("b", "won", None, None), ("c", "lost", None, None)])
        self.assertEqual((found["result"], found["top_two"]), ("winner", ["b"]))

    def test_an_orders_round_passes_by_group_and_counts_missing_orders(self):
        def orders(a_status):
            return judged("cpa", "insufficient", [
                group("a", a_status, "30.0", "25.0", "36.0", purchases="24"),
                group("b", "does_not_pass", "50.0", "41.0", "60.0", purchases="21"),
                group("c", "insufficient", purchases="8")])
        found = orders("passes")
        self.assertEqual(picked(found, "outcome", "goal", "purchases", "remaining"),
                         [("a", "retry_later", "meets_goal", "24", 0), ("b", "retry_later", "misses_goal", "21", 0),
                          ("c", "not_yet", "not_clear", "8", 12)])
        self.assertEqual(found["result"], "passed")
        self.assertEqual(orders("uncertain")["result"], "none_passed")


def judged_round(ordinal, compares, result, *, top_two=("g1", "g2"), current=True, state="evaluated", groups=(),
                 metric="cost_per_add_to_cart"):
    return {"id": f"r{ordinal}", "ordinal": ordinal, "state": state, "compares": compares, "metric": metric,
            "result": result, "current": current, "top_two": list(top_two), "groups": list(groups)}


def card(gid, outcome, *, goal=None, estimate="1.0"):
    return {"id": gid, "outcome": outcome, "goal": goal, "estimate": estimate}


class LadderNextStepTests(unittest.TestCase):
    def test_what_can_follow_a_round(self):
        for latest, expected in (
                (judged_round(1, "claims", "winner"), (["expressions", "end"], "expressions")),
                (judged_round(2, "expressions", "winner"), (["elements", "end"], "elements")),
                (judged_round(1, "claims", "no_conclusion"), (["rerun_top_two", "new_claims", "end"], None)),
                (judged_round(2, "expressions", "no_conclusion"), (["rerun_top_two", "end"], None)),
                (judged_round(3, "elements", "passed", metric="cpa"), (["elements", "end"], None)),
                (judged_round(3, "elements", "none_passed", metric="cpa"), (["elements", "end"], None)),
                (judged_round(1, "claims", "no_conclusion", top_two=["g1"]), (["new_claims", "end"], None)),
                (judged_round(1, "claims", None, top_two=[]), (["end"], None)),
                (judged_round(1, "claims", "winner", current=False), (["end"], None)),
                (judged_round(1, "claims", "winner", state="closed"), ([], None))):
            with self.subTest(latest=latest):
                self.assertEqual(ladder.next_steps(latest), expected)

    def test_groups_passed_by_orders_in_any_elements_round_stand_cheapest_first(self):
        rounds = [judged_round(1, "claims", "winner", groups=[card("g1", "won")]),
                  judged_round(2, "expressions", "winner", groups=[card("e1", "won")]),
                  judged_round(3, "elements", "passed", metric="cpa", groups=[
                      card("x1", "retry_later", goal="meets_goal", estimate="35.0"),
                      card("x2", "retry_later", goal="misses_goal", estimate="20.0")]),
                  judged_round(4, "elements", "passed", metric="cpa", groups=[
                      card("y1", "retry_later", goal="meets_goal", estimate="30.0")])]
        found = ladder.standing(rounds)
        self.assertEqual((found["kind"], found["metric"]), ("passed_by_orders", "cpa"))
        self.assertEqual([(g["id"], g["round_id"], g["ordinal"]) for g in found["groups"]],
                         [("y1", "r4", 4), ("x1", "r3", 3)])

    def test_without_orders_the_latest_winner_by_adds_leads(self):
        def rounds(second):
            return [judged_round(1, "claims", "winner", groups=[card("g1", "won"), card("g2", "lost")]),
                    judged_round(2, "expressions", second, groups=[card("e1", "lost"), card("e2", "won")]),
                    judged_round(3, "elements", "none_passed", metric="cpa",
                                 groups=[card("x1", "retry_later", goal="misses_goal")])]
        found = ladder.standing(rounds("winner"))
        self.assertEqual((found["kind"], found["metric"], [(g["id"], g["ordinal"]) for g in found["groups"]]),
                         ("leading", "cost_per_add_to_cart", [("e2", 2)]))
        found = ladder.standing(rounds("no_conclusion"))
        self.assertEqual([g["id"] for g in found["groups"]], ["g1"])

    def test_no_winner_and_no_orders_stand_for_nothing(self):
        nothing = {"kind": "none", "metric": None, "groups": []}
        self.assertEqual(ladder.standing([judged_round(1, "claims", "no_conclusion", groups=[card("g1", "retry_later")])]),
                         nothing)
        self.assertEqual(ladder.standing([judged_round(1, "claims", None, groups=[])]), nothing)
