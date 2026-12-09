"""Ladder tests through the interfaces (#318): the result of a ladder round."""
import json
from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import func, select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import new_id
from app.marketing import ad_test_plans, ladder
from app.marketing.ad_tests_contracts import MarketingLadderQuote, MarketingTestDetail
from app.marketing.models import MarketingProjectRecord, MarketingRevisionRecord
from tests.test_marketing_adds_to_cart import AddsToCartRoundFixtures
from tests.test_marketing_ladder import ROUNDS
from tests.test_marketing_test_package import PackageCommands
from tests.test_marketing_test_schedule import days
from tests.test_marketing_test_start import TestStartFixtures


class LadderResultTests(AddsToCartRoundFixtures):
    def make_ladder(self, test_id):
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, test_id).ladder_json = {
                "version": 1, "adds_to_cart_tracked": True, "target_cost": "30.00",
                "estimate": ladder.estimate(2, Decimal("30"), 7, adds_to_cart_tracked=True)}

    def test_an_adds_round_of_a_ladder_lists_no_goal_and_no_orders_left(self):
        test_id, row = self.adds_round()  # threshold 7.5: without the guard every group "meets the goal"
        self.make_ladder(test_id)
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
        self.evaluate(row["id"])
        result = self.result(test_id, row["id"])
        self.assertIsNotNone(result["evaluation_id"])
        self.assertEqual((result["comparisons"], result["min_purchases"]), ([], 20))
        self.assertNotIn("meets_goal", json.dumps(result))
        self.assertNotIn("remaining_purchases", json.dumps(result))

    def test_an_orders_round_reads_the_same_with_or_without_ladder_json(self):
        test_id, row = self.bound_test()
        self.upload(row["id"], days(date(2025, 1, 1), 7), purchases=10)
        self.evaluate(row["id"])
        before = self.result(test_id, row["id"])
        self.assertTrue(before["comparisons"])
        self.make_ladder(test_id)
        self.assertEqual(self.result(test_id, row["id"]), before)


class LadderFixtures(PackageCommands, TestStartFixtures):
    def pass_ads(self, project, *combination_ids, decision="passed"):
        ads = self.ads(project)
        for combination_id in combination_ids:
            body = {"decision": decision, "reasons": ["unusable"] if decision == "rejected" else [], "note": ""}
            response = self.client.post(
                f"/api/v1/marketing/ideas/{project['id']}/ads/{ads[combination_id]['asset_version_id']}/qc",
                json=body, headers={"Idempotency-Key": uuid4().hex})
            self.assertEqual(response.status_code, 200, response.text)

    def ladder_quote(self, project, expect=200, **params):
        query = {"target_cost": "40", "round_budget": "400", "duration_days": 7, "adds_to_cart_tracked": "true"}
        query.update({key: str(value).lower() if isinstance(value, bool) else value for key, value in params.items()})
        response = self.client.get(f"/api/v1/marketing/ideas/{project['id']}/ladder-quote", params=query)
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingLadderQuote.model_validate(response.json())
        return response.json()

    def start_ladder(self, project, quote=None, expect=201, key=None, revision=None, **params):
        answers = {"target_cost": "40", "round_budget": "400", "duration_days": 7, "adds_to_cart_tracked": True, **params}
        quote = quote or self.ladder_quote(project, **params)
        body = {"answers": answers, "quote_hash": quote["quote_hash"],
                "asset_version_ids": sorted(i for s in quote["subjects"] for i in s["asset_version_ids"])}
        headers = self.headers(revision or self.read_ideas(project)["revision"], key)
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ladder", headers=headers, json=body)
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 201:
            MarketingTestDetail.model_validate(response.json())
            self.assertEqual(response.headers["etag"], '"1"')
            self.assertNotIn("location", response.headers)
        return response.json()

    def ladder_of(self, test_id):
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, test_id)
            return row.ladder_json


class LadderQuoteTests(LadderFixtures):
    def test_passed_ads_of_two_claims_are_quoted_as_the_claims_round(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        quote, ads = self.ladder_quote(project), self.ads(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["not_exportable"]), (True, None, []))
        self.assertEqual([(s["angle_id"], s["combination_ids"], s["budget"], s["expected_adds_to_cart"])
                          for s in quote["subjects"]], [("a1", ["c1_1", "c1_2"], "200.00", 20), ("a2", ["c2_1"], "200.00", 20)])
        self.assertEqual(quote["subjects"][1]["asset_version_ids"], [ads["c2_1"]["asset_version_id"]])
        self.assertEqual((quote["metric"], quote["attribution_window"], quote["attribution_lag_days"], quote["min_adds_to_cart"],
                          quote["estimated_cost_per_add_to_cart"], quote["tier"], quote["needed_budget"]),
                         ("cost_per_add_to_cart", "1d_click", 2, 20, "10.00", "enough", "400.00"))
        self.assertEqual((quote["rounds"], quote["default_media_budget"], quote["media_budget"], quote["max_small_rounds"]),
                         (ROUNDS, "3600.00", "3600.00", 3))
        self.assertEqual(date.fromisoformat(quote["conclusion_date"]) - date.fromisoformat(quote["end_date"]), timedelta(days=3))
        self.assertEqual(quote["checks"], {"available": True, "unavailable_reason": None, "quantity": 3,
                                           "maximum_cost": "0", "currency": "USD"})

    def test_untracked_adds_are_quoted_by_ctr(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        tracked, quote = self.ladder_quote(project), self.ladder_quote(project, adds_to_cart_tracked=False)
        self.assertEqual((quote["metric"], quote["min_adds_to_cart"], quote["attribution_lag_days"]), ("ctr", None, 2))
        self.assertEqual([r["metric"] for r in quote["rounds"]], ["ctr", "ctr", "cpa"])
        self.assertIn(ad_test_plans.LADDER_TEXT["en-US"]["ctr_limit"], quote["limitations"])
        self.assertNotEqual(quote["quote_hash"], tracked["quote_hash"])

    def test_passed_ads_are_not_filtered_by_export_and_each_is_named(self):  # E3
        project = self.checked_ads()  # every ad is still a draft
        self.pass_ads(project, "c1_1", "c2_1")
        quote, ads = self.ladder_quote(project), self.ads(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (False, "ads_not_exportable"))
        self.assertEqual(sorted(r["asset_version_id"] for r in quote["not_exportable"]),
                         sorted(ads[c]["asset_version_id"] for c in ("c1_1", "c2_1")))
        self.assertEqual({r["status"] for r in quote["not_exportable"]}, {"draft"})

    def test_only_current_passes_are_in_the_round(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1", "c3_1")
        self.pass_ads(project, "c3_1", decision="rejected")
        self.keep(project, "c2_2")  # kept is not passed
        quote, ads = self.ladder_quote(project), self.ads(project)
        self.assertEqual([s["angle_id"] for s in quote["subjects"]], ["a1", "a2"])
        self.assertEqual(sorted(i for s in quote["subjects"] for i in s["asset_version_ids"]),
                         sorted(ads[c]["asset_version_id"] for c in ("c1_1", "c2_1")))

    def test_one_claim_or_nothing_passed_is_no_claims_round(self):
        project = self.exportable()
        self.keep(project, "c1_1", "c2_1")  # kept is not passed
        nothing = self.ladder_quote(project)
        self.pass_ads(project, "c1_1", "c1_2")
        one = self.ladder_quote(project)
        self.assertEqual((nothing["available"], nothing["unavailable_reason"]), (False, "no_passed_ads"))
        self.assertEqual((one["available"], one["unavailable_reason"]), (False, "claims_too_few"))

    def test_a_round_budget_over_the_whole_test_is_refused_until_the_cap_is_raised(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        quote = self.ladder_quote(project, round_budget="3600.01")
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["plan_error"]),
                         (False, "plan_invalid", "small_round_budget_exceeds_media_budget"))
        raised = self.ladder_quote(project, round_budget="3600.01", media_budget="5000")
        self.assertEqual((raised["available"], raised["media_budget"], raised["default_media_budget"]),
                         (True, "5000.00", "3600.00"))

    def test_the_hash_covers_the_passed_ads_and_the_fourth_answer(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        first = self.ladder_quote(project)["quote_hash"]
        self.assertEqual(self.ladder_quote(project)["quote_hash"], first)
        self.pass_ads(project, "c2_2")
        self.assertNotEqual(self.ladder_quote(project)["quote_hash"], first)
        self.pass_ads(project, "c2_2", decision="rejected")
        self.assertEqual(self.ladder_quote(project)["quote_hash"], first)
        self.assertNotEqual(self.ladder_quote(project, adds_to_cart_tracked=False)["quote_hash"], first)

    def test_quoting_writes_nothing(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")

        def counts():
            with tenant_session(self.context) as session:
                return (session.get(MarketingProjectRecord, project["id"]).revision,
                        session.scalar(select(func.count()).select_from(MarketingRevisionRecord)),
                        session.scalar(select(func.count()).select_from(MarketingProjectRecord)))
        before = counts()
        self.ladder_quote(project)
        self.assertEqual(counts(), before)


class LadderQuoteAccessTests(LadderFixtures):
    PARAMS = {"target_cost": "40", "round_budget": "400", "duration_days": 7, "adds_to_cart_tracked": "true"}

    def get(self, project_id):
        return self.client.get(f"/api/v1/marketing/ideas/{project_id}/ladder-quote", params=self.PARAMS)

    def test_another_workspace_and_other_flows_are_not_found(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        plan_first, _, _ = self.confirmed_plan()
        test_id, _ = self.make_test(source=project["id"], freeze=False)
        for project_id in (plan_first, test_id, "mp_missing"):
            response = self.get(project_id)
            self.assertEqual((response.status_code, response.json()["code"]), (404, "marketing_project_not_found"), project_id)
        other = self._make_context()
        self.use(other)
        theirs, missing = self.get(project["id"]), self.get(new_id("mp"))
        self.assertEqual((theirs.status_code, theirs.json()["code"], theirs.json()["detail"]),
                         (missing.status_code, missing.json()["code"], missing.json()["detail"]))
        self.assertEqual(theirs.status_code, 404)
        self.use(self.context)
        self.assertTrue(self.ladder_quote(project)["available"])
