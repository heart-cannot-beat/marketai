import unittest
from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from pydantic import ValidationError

from app.adapters.persistence.database import tenant_session
from app.experiments.judge import judge
from app.marketing.ad_test_progress_contracts import MarketingTestProgress
from app.marketing.ad_test_schedule import remaining_adds_to_cart
from app.marketing.evaluation import evaluate_snapshot
from app.marketing import ad_test_plans, metrics, planner, service, workflow
from app.marketing.contracts import TestPlan as MarketingTestPlan  # as tests/test_marketing_test_quote.py does
from app.marketing.service import digest  # sha256 of sorted-key JSON, as used for the digests below
from app.marketing.workflow_contracts import EvaluationProtocol, MIN_ADDS_TO_CART, min_adds_to_cart
from app.marketing.workflow_models import MarketingAdBindingRecord, MarketingRoundRecord
from tests.test_marketing_evaluation import fixture
from tests.test_marketing_test_progress import ProgressFixtures
from tests.test_marketing_test_quote import ANSWERS, conditions, ideas_row, kept
from tests.test_marketing_test_schedule import days
from tests.test_marketing_workflow import MarketingWorkflowFixtures

ATC = metrics.META_EXPORT["adds_to_cart"]
SETTING = metrics.META_EXPORT["attribution_column"][0]
ONE_DAY = metrics.META_EXPORT["attribution_values"]["1d_click"][0]
SEVEN_DAY = metrics.META_EXPORT["attribution_values"]["7d_click_1d_view"][0]


def round_of(metric, window="1d_click"):
    return SimpleNamespace(start_date=date(2025, 1, 1), end_date=date(2025, 1, 7),
                           snapshot_json={"plan": {"rules": {"business_metric": metric}}, "attribution_window": window})


def upload(csv_text, window="1d_click", field_mapping=None):
    return SimpleNamespace(csv_text=csv_text, currency="USD", attribution_window=window, field_mapping=field_mapping or {})


def read(row, body):
    issues = []
    rows, mapping = metrics.read_rows(row, body, {"9001": SimpleNamespace(entry_id="e1")},
                                      lambda n, f, c, **p: issues.append(metrics.preflight_issue(n, f, c, **p)))
    return rows, mapping, issues


ADDS = round_of("cost_per_add_to_cart")
HEADER = f"Day,Ad ID,Amount spent (USD),Impressions,Link clicks,{ATC[0]},{SETTING}\n"
#: An order round's export that also has both new columns; its setting would not match a 7-day round.
ORDER_CSV = (f"Day,Ad ID,Amount spent (USD),Impressions,Link clicks,Purchases,Website purchases conversion value,"
             f"{ATC[0]},{SETTING}\n2025-01-01,9001,12.50,1000,30,2,80.00,4,{ONE_DAY}\n"
             f"2025-01-02,9001,11.00,900,25,,,,{ONE_DAY}\n")
#: digest([rows, mapping, issues]) of ORDER_CSV on a 7d_click_1d_view round, computed on main 8079db3 before L2.
READ_BEFORE_L2 = {"cpa": "d30ae7f02a3dcb1f1bb16ae0748bdf6c9a4b5435680881df838ede5c86d2e44d",
                  "roas": "777bfb262de9f6a61ba495760ed8898544b35b50fe4e3ca3d6d6f55b87b1cc46",
                  "ctr": "5d7e9ff301e088740268dc821c80c94c40c2931f36f95579bb835a74f6b5e969"}


class AddsToCartReadingTests(unittest.TestCase):
    def test_an_adds_round_reads_the_adds_column_and_needs_no_orders(self):
        rows, mapping, issues = read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{ONE_DAY}\n"))
        self.assertEqual((rows[0]["adds_to_cart"], mapping["adds_to_cart"], issues), ("4", ATC[0], []))

    def test_meta_attribution_setting_must_match_the_round(self):
        for cell in (SEVEN_DAY, "28-day click"):
            issues = read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{cell}\n"))[2]
            self.assertEqual(issues, [{"row": 2, "field": "attribution_window", "code": "row_attribution_mismatch",
                                       "params": {"expected": ONE_DAY, "found": cell}}])
        for cell in (ONE_DAY, f" {ONE_DAY.upper()} ", ""):
            self.assertEqual(read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{cell}\n"))[2], [])
        no_setting = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks," + ATC[0] + "\n"
                      "2025-01-01,9001,12.50,1000,30,4\n")
        self.assertEqual(read(ADDS, upload(no_setting))[2], [])

    def test_a_seven_day_adds_round_expects_the_seven_day_setting(self):
        seven = round_of("cost_per_add_to_cart", "7d_click_1d_view")
        body = upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{ONE_DAY}\n", "7d_click_1d_view")
        self.assertEqual(read(seven, body)[2], [{"row": 2, "field": "attribution_window", "code": "row_attribution_mismatch",
                                                 "params": {"expected": SEVEN_DAY, "found": ONE_DAY}}])

    def test_order_rounds_and_plan_first_read_exactly_as_before(self):
        for metric, expected in READ_BEFORE_L2.items():
            rows, mapping, issues = read(round_of(metric, "7d_click_1d_view"), upload(ORDER_CSV, "7d_click_1d_view"))
            self.assertEqual(digest([rows, mapping, issues]), expected, metric)
        issues = read(round_of("cpa"), upload(ORDER_CSV, field_mapping={"adds_to_cart": ATC[0]}))[2]
        self.assertEqual(issues[0], {"row": 1, "field": "headers", "code": "unknown_mapping_field"})

    def test_an_empty_adds_cell_is_missing_not_zero(self):
        text = HEADER + f"2025-01-01,9001,12.50,1000,30,-1,{ONE_DAY}\n2025-01-02,9001,11.00,900,25,,{ONE_DAY}\n"
        rows, _, issues = read(ADDS, upload(text))
        self.assertIn({"row": 3, "field": "adds_to_cart", "code": "missing_value"}, issues)
        self.assertIsNone(rows[1]["adds_to_cart"])
        self.assertIn({"row": 2, "field": "adds_to_cart", "code": "invalid_nonnegative_number"}, issues)

    def test_an_adds_round_without_the_column_says_what_is_missing(self):
        text = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks\n"
                "2025-01-01,9001,12.50,1000,30\n2025-01-02,9001,11.00,900,25\n")
        issues = read(ADDS, upload(text))[2]
        self.assertEqual(issues[0], {"row": 1, "field": "adds_to_cart", "code": "required_column_missing"})
        self.assertEqual([(i["field"], i["code"]) for i in issues[1:]], [("adds_to_cart", "missing_value")] * 2)

    def test_website_adds_to_cart_reads_and_both_columns_are_ambiguous(self):
        only = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks," + ATC[1] + "\n2025-01-01,9001,12.50,1000,30,4\n")
        self.assertEqual(read(ADDS, upload(only))[1]["adds_to_cart"], ATC[1])
        both = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks," + ",".join(ATC[:2]) + "\n2025-01-01,9001,12.50,1000,30,4,4\n")
        self.assertIn({"row": 1, "field": "adds_to_cart", "code": "ambiguous_column_mapping",
                       "params": {"columns": list(ATC[:2])}}, read(ADDS, upload(both))[2])

    def test_the_chinese_interface_name_of_the_adds_column_reads(self):
        text = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks,加入购物车次数\n"
                "2025-01-01,9001,12.50,1000,30,4\n")
        rows, mapping, issues = read(ADDS, upload(text))
        self.assertEqual((rows[0]["adds_to_cart"], mapping["adds_to_cart"], issues), ("4", "加入购物车次数", []))
        self.assertIn("加入购物车次数", ATC)
        self.assertNotIn("归因设置", metrics.META_EXPORT["attribution_column"])

    def test_the_adds_column_can_be_mapped_by_hand(self):
        text = "Day,Ad ID,Amount spent (USD),Impressions,Link clicks,ATC (website)\n2025-01-01,9001,12.50,1000,30,4\n"
        rows, mapping, issues = read(ADDS, upload(text, field_mapping={"adds_to_cart": "ATC (website)"}))
        self.assertEqual((rows[0]["adds_to_cart"], mapping["adds_to_cart"], issues), ("4", "ATC (website)", []))
        issues = read(ADDS, upload(text, field_mapping={"add_to_carts": "ATC (website)"}))[2]
        self.assertIn({"row": 1, "field": "headers", "code": "unknown_mapping_field"}, issues)


V1 = {"version": "marketing-eval-v1", "min_days": 7, "min_impressions": 1000, "min_clicks": 20, "min_purchases": 20,
      "min_spend": "20", "alpha": "0.05", "attribution_lag_days": 8, "allocation": "equal_budget",
      "max_spend_ratio": "2", "checkpoint": "end_of_window"}


def adds_plan():
    plan = ad_test_plans.build_plan(ideas_row(), kept("c1", "c3"), ANSWERS, conditions())
    return plan.model_copy(update={"rules": plan.rules.model_copy(
        update={"business_metric": "cost_per_add_to_cart", "threshold": Decimal("2.5")})})


class AddsToCartRulesTests(unittest.TestCase):
    def test_a_protocol_without_the_key_reads_and_dumps_as_before(self):
        self.assertEqual(EvaluationProtocol().model_dump(mode="json"), V1)
        read = EvaluationProtocol.model_validate(V1)
        self.assertEqual((read.min_adds_to_cart, read.model_dump(mode="json"), min_adds_to_cart(V1)), (None, V1, 20))
        self.assertEqual(MIN_ADDS_TO_CART, 20)

    def test_min_adds_to_cart_is_kept_once_set(self):
        self.assertEqual(EvaluationProtocol(min_adds_to_cart=30).model_dump(mode="json"), {**V1, "min_adds_to_cart": 30})
        self.assertEqual(min_adds_to_cart({**V1, "min_adds_to_cart": 30}), 30)
        for bad in (4, 1000001):
            with self.assertRaises(ValidationError):
                EvaluationProtocol(min_adds_to_cart=bad)

    def test_a_plan_first_plan_is_refused_and_a_test_plan_is_not(self):
        plan = adds_plan()
        self.assertEqual(MarketingTestPlan.model_validate(plan.model_dump(mode="json")).rules.business_metric,
                         "cost_per_add_to_cart")
        row = SimpleNamespace(understanding_json=ad_test_plans.understanding(ideas_row()))
        for confirming in (False, True):
            with self.assertRaises(service.MarketingError) as caught:
                service.validate_plan(row, plan, confirming=confirming)
            self.assertEqual((caught.exception.code, caught.exception.status), ("metric_not_available", 422))
        ad_test_plans.check_plan(ideas_row(), plan)  # a test project's plan may use it

    def test_the_planner_is_still_offered_three_metrics(self):
        for competitor in (False, True):
            schema = planner.planner_plan_schema(competitor=competitor)
            self.assertEqual(schema["$defs"]["DecisionRules"]["properties"]["business_metric"]["enum"],
                             ["cpa", "roas", "ctr"])


class AddsToCartPlanFirstTests(MarketingWorkflowFixtures):
    def test_a_plan_first_project_cannot_save_or_confirm_the_metric(self):
        project = self.drafted()
        plan = {**project["plan"], "rules": {**project["plan"]["rules"], "business_metric": "cost_per_add_to_cart"}}
        for command in ("save_plan", "confirm_plan"):
            response = self.edit(project, command, plan=plan)
            self.assertEqual((response.status_code, response.json().get("code")), (422, "metric_not_available"),
                             response.text)
        self.assertEqual(self.read(project)["revision"], project["revision"])

    def test_a_round_frozen_without_the_key_replays_and_reads_as_before(self):
        project = self.confirmed()
        row = self.start_round(project)
        self.assertNotIn("min_adds_to_cart", row["snapshot"]["protocol"])
        self.assertEqual(self.start_round(project)["id"], row["id"])
        response = self.client.post(f"/api/v1/marketing/projects/{project['id']}/rounds",
                                    headers=self.headers(project["revision"]), json={
            "start_date": "2025-01-01", "end_date": "2025-01-07", "account_timezone": "UTC", "execution_mode": "mock",
            "protocol": {"min_days": 7, "min_impressions": 1000, "min_clicks": 20, "min_purchases": 20,
                         "min_spend": "20", "min_adds_to_cart": 30}})
        self.assertEqual((response.status_code, response.json().get("code")), (409, "round_already_frozen"), response.text)


class AddsToCartRoundFixtures(ProgressFixtures):
    def adds_round(self) -> tuple[str, dict]:
        """bound_test()'s round with its snapshot judging by cost per add to cart: threshold "7.5", "1d_click"."""
        test_id, row = self.bound_test()
        with tenant_session(self.context) as session:
            record = session.get(MarketingRoundRecord, row["id"])
            snapshot = {**record.snapshot_json, "attribution_window": "1d_click"}
            plan = {**snapshot["plan"], "rules": {**snapshot["plan"]["rules"], "business_metric": "cost_per_add_to_cart",
                                                  "threshold": "7.5"}}
            record.snapshot_json = {**snapshot, "plan": plan, "plan_hash": digest(plan)}
        return test_id, self.round_row(row["id"])

    def adds_report(self, test_id, round_id, report_days, adds: str | dict[str, str] = "4", *, adds_column="Adds to cart",
                    attribution="1-day click", setting_header=None, times: dict[str, int] | None = None) -> tuple[dict, int]:
        """One row per day and bound Meta ad (spend 10 + the day's index, times ``times[ad]`` when given), then the
        test's own report preview and confirm with attribution_window "1d_click" and a customer file; (the
        preview's JSON, confirm's status)."""
        row, times = self.round_row(round_id), times or {}
        header = "Day,Ad ID,Amount spent (USD),Impressions,Link clicks" + (f",{adds_column}" if adds_column else "")
        header += f",{setting_header or SETTING}" if attribution is not None else ""
        text = header + "\n" + "".join(
            f"{day},{b['ad_id']},{(10 + index) * times.get(b['ad_id'], 1)},10000,100"
            + (f",{adds[b['ad_id']] if isinstance(adds, dict) else adds}" if adds_column else "")
            + (f",{attribution}" if attribution is not None else "") + "\n"
            for index, day in enumerate(report_days) for b in row["bindings"])
        body = self.csv(row, csv_text=text, attribution_window="1d_click")
        path = f"/api/v1/marketing/tests/{test_id}/rounds/{round_id}/report"
        preview = self.client.post(f"{path}/preview", headers=self.headers(row["revision"]),
                                   json={**body, "source_mode": "customer_file"})
        self.assertEqual(preview.status_code, 201, preview.text)
        confirmed = self.client.post(f"{path}/confirm", headers=self.headers(int(preview.headers["etag"].strip('"'))),
                                     json={"batch_id": preview.json()["id"]})
        return preview.json(), confirmed.status_code


class AddsToCartReportTests(AddsToCartRoundFixtures):
    def test_the_attribution_column_is_found_in_any_case_with_stray_spaces(self):
        test_id, row = self.adds_round()
        preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7),
                                              attribution="7-day click or 1-day view",
                                              setting_header="attribution setting ")
        self.assertEqual(({i["code"] for i in preview["issues"]}, confirmed), ({"row_attribution_mismatch"}, 409))

    def test_a_seven_day_export_is_refused_on_an_adds_round(self):
        test_id, row = self.adds_round()
        preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7),
                                              attribution="7-day click or 1-day view")
        self.assertEqual(({i["code"] for i in preview["issues"]}, preview["issues"][0]["params"], confirmed),
                         ({"row_attribution_mismatch"}, {"expected": "1-day click", "found": "7-day click or 1-day view"}, 409))
        preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
        self.assertEqual((preview["issues"], confirmed), ([], 200))

    def test_a_report_without_adds_or_with_an_empty_cell_is_refused(self):
        test_id, row = self.adds_round()
        preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7), adds_column=None)
        self.assertEqual(({k: preview["issues"][0][k] for k in ("row", "field", "code")}, confirmed),
                         ({"row": 1, "field": "adds_to_cart", "code": "required_column_missing"}, 409))
        preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7), adds="")
        self.assertEqual(({(i["field"], i["code"]) for i in preview["issues"]}, confirmed),
                         ({("adds_to_cart", "missing_value")}, 409))

    def test_an_adds_round_is_evaluated_by_cost_per_add_to_cart(self):
        test_id, row = self.adds_round()
        preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
        self.assertEqual((preview["issues"], confirmed), ([], 200))
        self.evaluate(row["id"])
        evaluation = self.round_row(row["id"])["evaluation"]
        self.assertEqual((evaluation["metric"], evaluation["qualified_asset_version_ids"], evaluation["all_assets_failed"]),
                         ("cost_per_add_to_cart", [], False))
        groups = [r for r in evaluation["results"] if r["kind"] == "group"]
        self.assertTrue(groups)
        for group in groups:
            self.assertEqual(Decimal(group["totals"]["adds_to_cart"]), 28 * len(group["entry_ids"]))
            self.assertEqual(Decimal(group["estimate"]), Decimal("3.25"))


def twin(metric, field, **config):
    """Seven days, spend 10..16 and 4 or 5 of ``field`` a day: 91 spent for 31."""
    daily = [{"spend": str(10 + d), "impressions": 1000, "clicks": 30, field: str(4 + d % 2)} for d in range(7)]
    return {"snapshot_hash": "d" * 64, "experiment": {"config": {"primary_metric": metric, f"{metric}_threshold": "7.5",
            "alpha": "0.05", "bootstrap_samples": 500, "min_days": 3, "min_impressions": 0, **config}},
            "entries": [{"id": "group:g1", "position": 0, "daily": daily}]}


#: digest(evaluate_snapshot(fixture())) under each rule (threshold), computed on main 8079db3 before L2.
EVALUATED_BEFORE_L2 = {"cpa": (None, "4dc02cfff7aaa36ad9c737a5671b494b4d7eefe3fc3d2ae1f5fa297933ce3189"),
                       "roas": ("1.5", "b33164a367e346a96b1357d09122194727098b26b912abc6679d2b1e75550b4a"),
                       "ctr": ("0.005", "60b93d1cb137c662a1d29f06a22f8428edf9bd88d1956c39128e5658981d1282")}


def adds_inputs(adds=None):
    """``fixture()`` judged by cost per add to cart (threshold 7.5): ads 0 and 1 (group g1) add 20 a day, ads 2-4
    (group g2) 4; ``adds`` maps an ad id to another daily value."""
    inputs = fixture()
    inputs["snapshot"]["plan"]["rules"].update(business_metric="cost_per_add_to_cart", threshold="7.5")
    for record in inputs["rows"]:
        record["adds_to_cart"] = str((adds or {}).get(record["ad_id"], "20" if record["ad_id"] in ("0", "1") else "4"))
    return inputs


def by_id(result):
    return {r["id"]: r for r in result["results"]}


class AddsToCartJudgeTests(unittest.TestCase):
    def test_cost_per_add_to_cart_is_spend_over_adds_with_the_cpa_bootstrap(self):
        adds = judge(twin("cost_per_add_to_cart", "adds_to_cart", min_adds_to_cart=20))["entries"][0]
        cpa = judge(twin("cpa", "purchases", min_purchases=20))["entries"][0]
        interval = ("estimate", "interval_low", "interval_high")
        self.assertEqual((adds["verdict"], *[adds[k] for k in interval]),
                         ("win", "2.935483870968", "2.562500000000", "3.357142857143"))
        self.assertEqual([adds[k] for k in interval], [cpa[k] for k in interval])
        self.assertEqual(adds["totals"]["adds_to_cart"], "31.000000000000")
        self.assertEqual(set(cpa["totals"]), {"days", "impressions", "clicks", "spend", "purchases", "purchase_value"})

    def test_fewer_adds_than_the_minimum_is_inconclusive_with_its_own_reason(self):
        short = judge(twin("cost_per_add_to_cart", "adds_to_cart", min_adds_to_cart=32))["entries"][0]
        self.assertEqual((short["verdict"], short["reason_codes"]), ("inconclusive", ["insufficient_adds_to_cart"]))
        enough = judge(twin("cost_per_add_to_cart", "adds_to_cart", min_adds_to_cart=31))["entries"][0]
        self.assertEqual(enough["verdict"], "win")


class AddsToCartEvaluationTests(unittest.TestCase):
    def test_order_roas_and_click_rounds_are_evaluated_exactly_as_before(self):
        for metric, (threshold, expected) in EVALUATED_BEFORE_L2.items():
            inputs = fixture()
            if threshold:
                inputs["snapshot"]["plan"]["rules"].update(business_metric=metric, threshold=threshold)
            self.assertEqual(digest(evaluate_snapshot(inputs)), expected, metric)

    def test_the_lower_cost_per_add_to_cart_is_the_one_that_separates(self):
        result = evaluate_snapshot(adds_inputs())
        groups = {r["id"]: r for r in result["results"] if r["kind"] == "group"}
        self.assertEqual((result["metric"], result["relative_status"], result["relative_group_ids"]),
                         ("cost_per_add_to_cart", "separated_under_observed_conditions", ["group:g1"]))
        self.assertEqual((groups["group:g1"]["estimate"], groups["group:g2"]["estimate"]), ("0.650000000000", "3.250000000000"))
        self.assertEqual(groups["group:g1"]["totals"]["adds_to_cart"], "280.000000000000")

    def test_other_rounds_have_no_adds_to_cart_total(self):
        for threshold, metric in (("1.5", "roas"), ("0.005", "ctr"), (None, "cpa")):
            inputs = fixture()
            if threshold:
                inputs["snapshot"]["plan"]["rules"].update(business_metric=metric, threshold=threshold)
            self.assertTrue(all("adds_to_cart" not in r["totals"] for r in evaluate_snapshot(inputs)["results"]), metric)

    def test_an_adds_round_qualifies_no_ad_and_never_ends_with_none_qualified(self):
        result = evaluate_snapshot(adds_inputs())
        self.assertEqual(result["qualified_asset_version_ids"], [])
        inputs = adds_inputs()
        inputs["snapshot"]["plan"]["rules"]["threshold"] = "0.01"
        result = evaluate_snapshot(inputs)
        self.assertTrue(all(r["business_status"] == "does_not_pass" for r in result["results"] if r["kind"] == "asset"))
        self.assertFalse(result["all_assets_failed"])

    def test_the_minimum_comes_from_the_protocol_and_is_twenty_without_it(self):
        inputs = adds_inputs({"0": "2"})
        self.assertIn("insufficient_adds_to_cart", by_id(evaluate_snapshot(inputs))["asset:v0"]["reason_codes"])
        inputs["snapshot"]["protocol"]["min_adds_to_cart"] = 10
        self.assertNotIn("insufficient_adds_to_cart", by_id(evaluate_snapshot(inputs))["asset:v0"]["reason_codes"])

    def test_an_unknown_add_to_cart_is_missing_and_orders_are_not_needed(self):
        inputs = adds_inputs()
        for record in inputs["rows"]:
            record["purchases"] = None
        inputs["rows"][[r["ad_id"] for r in inputs["rows"]].index("3")]["adds_to_cart"] = None
        found = by_id(evaluate_snapshot(inputs))
        for entity in ("asset:v3", "group:g2"):
            self.assertIn("missing_metric_value", found[entity]["reason_codes"], entity)
        for entity in ("asset:v0", "group:g1"):
            self.assertNotIn("missing_metric_value", found[entity]["reason_codes"], entity)

    def test_identical_daily_costs_are_degenerate_as_for_cpa(self):
        inputs = adds_inputs()
        for record in inputs["rows"]:
            if record["ad_id"] in ("0", "1"):
                record["adds_to_cart"] = record["spend"]
        group = by_id(evaluate_snapshot(inputs))["group:g1"]
        self.assertEqual(group["interval_low"], group["interval_high"])
        self.assertEqual(group["business_status"], "uncertain")
        self.assertIn("degenerate_daily_uncertainty", group["reason_codes"])
        self.assertEqual(evaluate_snapshot(inputs)["relative_status"], "insufficient")


COMPARISON_KEYS = {"id", "label", "asset_version_ids", "spend", "purchases", "cost_per_purchase",
                   "remaining_purchases", "conditions_changed"}
PROGRESS_KEYS = {"test_id", "round_id", "revision", "provisional", "currency", "target_cost", "min_purchases",
                 "effective_start_date", "effective_end_date", "result_date", "data_through", "comparisons",
                 "deviations", "changed_ads"}


class AddsToCartProgressTests(AddsToCartRoundFixtures):
    def with_adds(self, test_id, round_id, status=200):
        """GET progress?include_adds_to_cart=true; checked against MarketingTestProgress on 200; the JSON."""
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/rounds/{round_id}/progress",
                                   params={"include_adds_to_cart": "true"})
        self.assertEqual(response.status_code, status, response.text)
        if status == 200:
            MarketingTestProgress.model_validate(response.json())
        return response.json()

    def test_with_the_flag_each_group_shows_adds_and_cost_per_add(self):
        test_id, row = self.adds_round()
        empty = self.with_adds(test_id, row["id"])
        self.assertEqual({(c["adds_to_cart"], c["cost_per_add_to_cart"]) for c in empty["comparisons"]}, {("0", None)})
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 3))
        for comparison in self.with_adds(test_id, row["id"])["comparisons"]:
            ads = len(comparison["asset_version_ids"])  # one Meta ad each
            self.assertEqual((comparison["adds_to_cart"], comparison["cost_per_add_to_cart"]),
                             (str(12 * ads), "2.75"))

    def test_without_the_flag_the_numbers_are_exactly_as_before(self):
        test_id, row = self.adds_round()
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 3))
        ad = row["handoff"]["entries"][0]["asset_version_id"]
        for body in (self.progress(test_id, row["id"]), self.deviate(test_id, row["id"], [ad])):
            self.assertEqual(set(body), PROGRESS_KEYS)
            for comparison in body["comparisons"]:
                self.assertEqual(set(comparison), COMPARISON_KEYS)

    def test_an_order_round_shows_no_adds_even_with_the_flag(self):
        test_id, row = self.bound_test()
        self.upload(row["id"], days(date(2025, 1, 1), 3), purchases=2)
        plain = self.progress(test_id, row["id"])
        flagged = self.with_adds(test_id, row["id"])
        for comparison in flagged["comparisons"]:
            self.assertEqual((comparison.pop("adds_to_cart"), comparison.pop("cost_per_add_to_cart")), (None, None))
            self.assertIsNone(comparison.pop("remaining_adds_to_cart"))
        self.assertIsNone(flagged.pop("min_adds_to_cart"))
        self.assertEqual(flagged, plain)

    def test_with_the_flag_each_group_shows_the_adds_still_needed(self):
        test_id, row = self.adds_round()
        empty = self.with_adds(test_id, row["id"])
        self.assertEqual(empty["min_adds_to_cart"], 20)
        self.assertEqual({c["remaining_adds_to_cart"] for c in empty["comparisons"]}, {20})
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 3))
        body = self.with_adds(test_id, row["id"])
        self.assertEqual(body["min_adds_to_cart"], 20)
        for comparison in body["comparisons"]:
            ads = len(comparison["asset_version_ids"])  # 12 adds per Meta ad
            self.assertEqual(comparison["remaining_adds_to_cart"], max(0, 20 - 12 * ads))

    def test_a_group_with_enough_adds_has_none_remaining(self):
        test_id, row = self.adds_round()
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 3), adds="10")  # 30 per Meta ad
        for comparison in self.with_adds(test_id, row["id"])["comparisons"]:
            self.assertEqual(comparison["remaining_adds_to_cart"], 0)

    def test_the_remaining_count_follows_the_frozen_minimum(self):
        test_id, row = self.adds_round()
        with tenant_session(self.context) as session:
            record = session.get(MarketingRoundRecord, row["id"])
            record.snapshot_json = {**record.snapshot_json,
                                    "protocol": {**record.snapshot_json["protocol"], "min_adds_to_cart": 30}}
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 3), adds="1")  # 3 per Meta ad
        body = self.with_adds(test_id, row["id"])
        self.assertEqual(body["min_adds_to_cart"], 30)
        for comparison in body["comparisons"]:
            self.assertEqual(comparison["remaining_adds_to_cart"], 30 - 3 * len(comparison["asset_version_ids"]))

    def test_without_the_flag_the_remaining_fields_are_absent(self):
        test_id, row = self.adds_round()
        body = self.progress(test_id, row["id"])
        self.assertNotIn("min_adds_to_cart", body)
        self.assertTrue(all("remaining_adds_to_cart" not in c for c in body["comparisons"]))

    def test_another_workspace_cannot_read_it_with_the_flag(self):
        test_id, row = self.adds_round()
        self.use(self._make_context())
        body = self.with_adds(test_id, row["id"], 404)
        self.assertEqual(body["code"], "marketing_test_not_found")


class RemainingAddsToCartTests(unittest.TestCase):
    def test_a_fraction_rounds_up(self):
        self.assertEqual(remaining_adds_to_cart({"min_adds_to_cart": 20}, "12.5"), 8)

    def test_reaching_or_passing_the_minimum_is_zero(self):
        self.assertEqual(remaining_adds_to_cart({"min_adds_to_cart": 20}, 20), 0)
        self.assertEqual(remaining_adds_to_cart({"min_adds_to_cart": 20}, Decimal("25")), 0)

    def test_a_protocol_without_the_minimum_uses_twenty(self):
        self.assertEqual(remaining_adds_to_cart({}, 5), 15)

    def test_no_adds_means_the_whole_minimum(self):
        self.assertEqual(remaining_adds_to_cart({"min_adds_to_cart": 30}, None), 30)


if __name__ == "__main__":
    unittest.main()
