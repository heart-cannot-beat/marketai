"""Ladder tests through the interfaces (#318): the result of a ladder round."""
import asyncio
import io
import json
import threading
import zipfile
from datetime import date, timedelta
from decimal import Decimal
from functools import partial
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from sqlalchemy import func, select, text

from app.adapters.persistence.database import tenant_session
from app import config
from app.adapters.persistence.models import AssetVersionRecord, new_id, utcnow
from app.marketing import ad_test_plans, ideas, ideas_qc, ladder
from app.platform.blob_store import CommittedBlobRef
from app.marketing.ad_tests_contracts import MarketingLadderQuote, MarketingTestDetail
from app.marketing.handoff_worker import execute_export
from app.marketing.models import MarketingAdQcMarkRecord, MarketingProjectRecord, MarketingRevisionRecord
from app.marketing.service import digest
from app.marketing.workflow_models import MarketingHandoffRecord, MarketingRoundRecord
from app.generation.review import create_review
from tests.test_marketing_adds_to_cart import AddsToCartRoundFixtures
from tests.test_marketing_ladder import CLAIMS, ROUNDS
from tests.test_marketing_first_batch import check_report
from tests.test_marketing_ideas_photos import PaidPhotoFixtures
from tests.test_marketing_ideas_revisions import RevisionFixtures
from tests.test_marketing_test_package import PackageCommands
from tests.test_marketing_test_schedule import days
from tests.test_marketing_test_start import TestStartFixtures


class LadderRoundFixtures(AddsToCartRoundFixtures):
    def make_ladder(self, test_id):
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, test_id).ladder_json = {
                "version": 1, "adds_to_cart_tracked": True, "target_cost": "30.00",
                "estimate": ladder.estimate(2, Decimal("30"), 7, adds_to_cart_tracked=True)}


class LadderResultTests(LadderRoundFixtures):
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

    def test_a_ctr_round_of_a_ladder_lists_no_goal_either(self):
        test_id, row = self.adds_round()
        with tenant_session(self.context) as session:  # adds to cart not tracked: the round is judged by click-through rate
            record = session.get(MarketingRoundRecord, row["id"])
            snapshot = record.snapshot_json
            plan = {**snapshot["plan"], "rules": {**snapshot["plan"]["rules"], "business_metric": "ctr", "threshold": "0.01"}}
            record.snapshot_json = {**snapshot, "plan": plan, "plan_hash": digest(plan)}
        self.make_ladder(test_id)
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
        self.evaluate(row["id"])
        result = self.result(test_id, row["id"])
        self.assertIsNotNone(result["evaluation_id"])
        self.assertEqual(result["comparisons"], [])
        self.assertNotIn("meets_goal", json.dumps(result))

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

    def exported(self, handoff_id):
        asyncio.run(execute_export(self.context, handoff_id, self.blobs))
        with tenant_session(self.context) as session:
            ref = CommittedBlobRef(**session.get(MarketingHandoffRecord, handoff_id).blob_json)
        content = asyncio.run(self.blobs.read_committed(ref, 10_000_000))
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            return {name: archive.read(name) for name in archive.namelist()}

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
        self.assertEqual((one["available"], one["unavailable_reason"]), (False, "passed_claims_too_few"))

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


class LadderStartTests(LadderFixtures):
    def snapshot_of(self, round_id):
        with tenant_session(self.context) as session:
            return session.get(MarketingRoundRecord, round_id).snapshot_json

    def test_one_start_opens_a_ladder_with_its_claims_round_frozen(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        started = self.start_ladder(project, self.ladder_quote(project))
        test = self.ladder_of(started["id"])
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, started["id"])
            self.assertEqual((row.flow, row.state, row.source_project_id), ("ads_test", "plan_confirmed", project["id"]))
        self.assertEqual(test, {"version": 1, "adds_to_cart_tracked": True, "target_cost": "40.00",
            "estimate": {"cost_per_add_to_cart": "10.00", "rounds": ROUNDS, "media_budget": "3600.00"}})
        self.assertEqual((started["comparison"], started["plan_summary"]["target_cost"]), ("claims", "40.00"))
        snapshot = self.snapshot_of(started["current_round_id"])
        rules, protocol = snapshot["plan"]["rules"], snapshot["protocol"]
        self.assertEqual((snapshot["plan"]["stage"], rules["business_metric"], Decimal(rules["threshold"]),
                          snapshot["attribution_window"], protocol["attribution_lag_days"], protocol["min_adds_to_cart"]),
                         ("screen_angles", "cost_per_add_to_cart", Decimal("10"), "1d_click", 2, 20))
        self.assertEqual([g["combination_ids"] for g in snapshot["plan"]["groups"]], [["c1_1", "c1_2"], ["c2_1"]])
        self.assertEqual(len(self.paired_calls(started["current_round_id"])), 3)
        self.assertEqual(self.events(started["id"]), ["marketing.confirm_plan", "marketing.ladder_started"])

    def test_untracked_adds_freeze_a_ctr_round(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        started = self.start_ladder(project, adds_to_cart_tracked=False)
        self.assertIs(self.ladder_of(started["id"])["adds_to_cart_tracked"], False)
        snapshot = self.snapshot_of(started["current_round_id"])
        rules = snapshot["plan"]["rules"]
        self.assertEqual((rules["business_metric"], Decimal(rules["threshold"])), ("ctr", Decimal("0.01")))
        self.assertNotIn("min_adds_to_cart", snapshot["protocol"])
        self.assertEqual((snapshot["protocol"]["attribution_lag_days"], snapshot["attribution_window"]), (2, "1d_click"))

    def test_the_same_key_replays_the_same_ladder(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        quote = self.ladder_quote(project)
        first = self.start_ladder(project, quote, key="ladder-key-1")
        again = self.start_ladder(project, quote, key="ladder-key-1")
        self.assertEqual(again, first)
        self.assertEqual(len(self.started_tests(project)), 1)
        self.assertEqual(len(self.paired_calls(first["current_round_id"])), 3)

    def test_one_product_has_one_test_in_progress_either_way(self):
        project = self.exportable()
        step_two = self.take_to_test(project, "c1_1", "c2_1")
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        refused = self.start_ladder(project, expect=409)
        self.assertEqual((refused["code"], refused["params"]["test_id"]), ("test_in_progress", step_two["id"]))
        self.close(step_two["current_round_id"])
        started = self.start_ladder(project)
        again = self.start_test(project, expect=409)
        self.assertEqual((again["code"], again["params"]["test_id"]), ("test_in_progress", started["id"]))

    def test_two_starts_at_once_open_one_ladder(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        quote = self.ladder_quote(project)
        revision = self.read_ideas(project)["revision"]
        barrier, results = threading.Barrier(2), []
        body = {"answers": {"target_cost": "40", "round_budget": "400", "duration_days": 7, "adds_to_cart_tracked": True},
                "quote_hash": quote["quote_hash"],
                "asset_version_ids": sorted(i for s in quote["subjects"] for i in s["asset_version_ids"])}

        def click():
            barrier.wait(timeout=10)
            response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ladder", json=body,
                                        headers=self.headers(revision))
            results.append((response.status_code, response.json().get("code")))
        threads = [threading.Thread(target=click) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
            self.assertFalse(thread.is_alive(), "a start hung")
        self.assertEqual(sorted(results, key=lambda r: r[0]), [(201, None), (409, "test_in_progress")])
        [test] = self.started_tests(project)
        with tenant_session(self.context) as session:
            rounds = session.scalars(select(MarketingRoundRecord).where(
                MarketingRoundRecord.workspace_id == self.context.workspace_id, MarketingRoundRecord.project_id == test.id)).all()
        self.assertEqual(len(rounds), 1)
        self.assertEqual(len(self.paired_calls(rounds[0].id)), 3)

    def test_detail_and_history_show_the_cost_per_order(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        started = self.start_ladder(project)
        detail = self.client.get(f"/api/v1/marketing/tests/{started['id']}").json()
        history = self.client.get("/api/v1/marketing/tests", params={"product_id": project["product_id"]}).json()
        self.assertEqual(detail["plan_summary"]["target_cost"], "40.00")
        self.assertEqual([t["plan_summary"]["target_cost"] for t in history["tests"]], ["40.00"])
        self.close(started["current_round_id"])
        step_two = self.take_to_test(project, "c1_1", "c2_1")
        self.assertEqual(step_two["plan_summary"]["target_cost"], "10")
        history = self.client.get("/api/v1/marketing/tests", params={"product_id": project["product_id"]}).json()
        self.assertEqual(sorted(t["plan_summary"]["target_cost"] for t in history["tests"]), ["10", "40.00"])


class LadderStartRefusalTests(LadderFixtures):
    def test_a_pass_since_the_quote_is_refused_and_a_reject_restores_it(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        quote = self.ladder_quote(project)
        self.pass_ads(project, "c3_1")
        refused = self.start_ladder(project, quote, expect=409)
        self.assertEqual(refused["code"], "ladder_quote_changed")
        self.nothing_started(project)
        self.pass_ads(project, "c3_1", decision="rejected")
        self.start_ladder(project, quote)

    def test_ads_that_may_not_be_exported_are_refused_and_named(self):  # E3
        project = self.checked_ads()
        self.pass_ads(project, "c1_1", "c2_1")
        refused = self.start_ladder(project, expect=409)
        ads = self.ads(project)
        self.assertEqual(refused["code"], "ads_not_exportable")
        self.assertEqual(sorted(item["asset_version_id"] for item in refused["params"]["ads"]),
                         sorted(ads[c]["asset_version_id"] for c in ("c1_1", "c2_1")))
        self.nothing_started(project)

    def test_an_ad_rejected_on_the_shared_review_chain_cannot_be_tested(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        rejected = self.ads(project)["c2_1"]["asset_version_id"]
        with tenant_session(self.context) as session:
            create_review(session, self.context, rejected, "rejected", "The charger's port is drawn wrong.",
                          self.context.initiator_id)
        refused = self.start_ladder(project, expect=409)
        self.assertEqual((refused["code"], refused["params"]["asset_version_ids"]), ("passed_ad_review_rejected", [rejected]))
        self.nothing_started(project)

    def test_the_ideas_revision_must_match_and_too_few_claims_start_nothing(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        quote = self.ladder_quote(project)
        stale = self.start_ladder(project, quote, expect=409, revision=self.read_ideas(project)["revision"] + 1)
        self.assertEqual(stale["code"], "stale_marketing_revision")
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ladder", headers=self.headers(),
                                    json={"answers": {"target_cost": "40", "round_budget": "400", "duration_days": 7,
                                                      "adds_to_cart_tracked": True},
                                          "quote_hash": quote["quote_hash"], "asset_version_ids": []})
        self.assertEqual(response.status_code, 428, response.text)
        self.nothing_started(project)
        self.pass_ads(project, "c2_1", decision="rejected")
        self.pass_ads(project, "c1_2")
        self.assertEqual(self.start_ladder(project, expect=409)["code"], "passed_claims_too_few")
        self.nothing_started(project)
        self.pass_ads(project, "c1_1", "c1_2", decision="rejected")
        self.assertEqual(self.start_ladder(project, expect=409)["code"], "no_passed_ads")
        self.nothing_started(project)

    def mix_modes(self, project, combination_id):
        """Make one passed ad a real one while the rest stay Controlled Mock examples."""
        version_id = self.ads(project)[combination_id]["asset_version_id"]
        with tenant_session(self.context) as session:
            session.get(AssetVersionRecord, version_id).execution_mode = "byok"

    def test_passed_ads_of_both_modes_are_not_quoted_and_start_nothing(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        self.mix_modes(project, "c2_1")
        quote = self.ladder_quote(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (False, "passed_ads_execution_mixed"))
        refused = self.start_ladder(project, quote, expect=409)
        self.assertEqual(refused["code"], "passed_ads_execution_mixed")
        self.nothing_started(project)


class LadderStartAccessTests(LadderFixtures):
    def test_another_workspace_cannot_start_a_ladder_of_these_ideas(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c2_1")
        quote = self.ladder_quote(project)
        revision = self.read_ideas(project)["revision"]
        body = {"answers": {"target_cost": "40", "round_budget": "400", "duration_days": 7, "adds_to_cart_tracked": True},
                "quote_hash": quote["quote_hash"],
                "asset_version_ids": sorted(i for s in quote["subjects"] for i in s["asset_version_ids"])}
        other = self._make_context()
        self.use(other)
        theirs = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ladder", headers=self.headers(revision), json=body)
        missing = self.client.post(f"/api/v1/marketing/ideas/{new_id('mp')}/ladder", headers=self.headers(revision), json=body)
        self.assertEqual((theirs.status_code, theirs.json()["code"]), (404, "marketing_project_not_found"))
        self.assertEqual((theirs.json()["code"], theirs.json()["detail"]), (missing.json()["code"], missing.json()["detail"]))
        self.use(self.context)
        self.nothing_started(project)

    def test_a_step_two_start_stores_no_ladder_not_a_json_null(self):  # E1
        project = self.exportable()
        test = self.take_to_test(project, "c1_1", "c2_1")
        with tenant_session(self.context) as session:
            stored = session.execute(text("SELECT ladder_json IS NULL FROM marketing_projects WHERE id = :id"),
                                     {"id": test["id"]}).scalar_one()
        self.assertEqual(stored, 1)


class LadderPackageTests(LadderFixtures):
    def test_the_claims_rounds_package_says_how_to_set_it_up_in_meta(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        test = self.start_ladder(project)
        self.answer_checks(test)
        self.package_test(test)
        [handoff_id] = self.handoff_ids(test["current_round_id"])
        with tenant_session(self.context) as session:
            self.assertEqual(session.get(MarketingHandoffRecord, handoff_id).manifest_json["ladder"], CLAIMS)
        files = self.exported(handoff_id)
        self.assertIn("create one ad set per group in Meta (2 ad sets)", files["README.txt"].decode())
        self.assertEqual(files["daily-metrics-template.csv"].decode("utf-8-sig").splitlines()[0],
                         "date,ad_id,spend,impressions,clicks,purchases,purchase_value,adds_to_cart")

    def test_a_step_two_package_has_no_ladder_terms(self):
        project = self.exportable()
        test = self.take_to_test(project, "c1_1", "c2_1")
        self.answer_checks(test)
        self.package_test(test)
        [handoff_id] = self.handoff_ids(test["current_round_id"])
        with tenant_session(self.context) as session:
            self.assertNotIn("ladder", session.get(MarketingHandoffRecord, handoff_id).manifest_json)
        self.assertNotIn("ad set per group", self.exported(handoff_id)["README.txt"].decode())


class LadderPassIsCheckTests(LadderFixtures, RevisionFixtures):
    """With the pass-is-check switch on, what a rejection or a later copy change takes out of export takes it out
    of a ladder's first round too, but a round already frozen keeps its package (#380)."""

    def setUp(self):
        super().setUp()
        patcher = patch.object(config, "PASS_IS_CHECK_ENABLED", True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def finished_and_verified(self):
        project = self.finished()
        self.verify_everything(project)
        return self.read_ideas(project)

    def test_take_to_test_names_a_passed_ad_whose_copy_changed(self):
        project = self.finished("byok")
        creative_id, upload = self.uploaded(project)
        self.place(project, creative_id, "c3_2")
        quote = self.checks_quote(project, "byok")
        self.start_checks(project, "byok", quote_hash=quote["quote_hash"])
        self.run_checks(project, AsyncMock(side_effect=lambda provider, model, credential, inputs, images:
                                           check_report(inputs)))
        self.verify_everything(project)
        self.pass_ads(project, "c1_1", "c2_1")
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            recipe = next(r for v, r in ideas.project_ads(session, self.context, row) if v.id == upload)
            session.add(MarketingAdQcMarkRecord(id=new_id("mqc"), workspace_id=self.context.workspace_id,
                project_id=row.id, asset_version_id=upload, decision="passed", reasons_json=[], note="", actor_id="u1",
                covers_json={"copy_hash": ideas_qc.copy_hash(ideas_qc.copy_of(row, recipe)), "check_id": "chk_1"},
                created_at=utcnow()))
        # Checked, verified and passed: the upload is exportable and the round is available.
        before = self.ladder_quote(project)
        self.assertEqual((before["available"], before["not_exportable"]), (True, []))
        self.assertEqual(self.ads(project)["c3_2"]["status"], "exportable")
        response = self.client.patch(f"/api/v1/marketing/ideas/{project['id']}/combinations/c3_2", headers=self.headers(
            self.read_ideas(project)["revision"]), json={"headline": "Charging made simple",
                                                         "body_copy": "Plug in tonight and let the charger do the rest."})
        self.assertEqual(response.status_code, 200, response.text)
        upload_ad = next(a for a in self.read_ideas(project)["ads"] if a["asset_version_id"] == upload)
        self.assertEqual((upload_ad["status"], [r["code"] for r in upload_ad["reasons"]]), ("draft", ["pass_outdated"]))
        quote = self.ladder_quote(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (False, "ads_not_exportable"))
        self.assertEqual([(r["asset_version_id"], [x["code"] for x in r["reasons"]]) for r in quote["not_exportable"]],
                         [(upload, ["pass_outdated"])])
        refused = self.start_ladder(project, expect=409)
        self.assertEqual(refused["code"], "ads_not_exportable")
        self.assertEqual([(i["asset_version_id"], [x["code"] for x in i["reasons"]]) for i in refused["params"]["ads"]],
                         [(upload, ["pass_outdated"])])
        self.nothing_started(project)

    def test_a_frozen_round_is_not_affected_by_a_later_rejection(self):
        project = self.finished_and_verified()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        test = self.start_ladder(project)
        self.answer_checks(test)
        round_id = test["current_round_id"]
        self.pass_ads(project, "c1_1", decision="rejected")
        asset_id = self.ads(project)["c1_1"]["asset_version_id"]
        # The round's package is still made, built and handed out with the ad in it.
        self.assertEqual(self.package_test(test)["handoff_state"], "queued")
        [handoff_id] = self.handoff_ids(round_id)
        self.assertIn(asset_id, [e["asset_version_id"] for e in
                                 self.round_read(round_id)["handoff"]["entries"]])
        self.exported(handoff_id)
        link = self.client.post(f"/api/v1/marketing/rounds/{round_id}/download-intent", headers=self.headers())
        self.assertEqual(link.status_code, 201, link.text)
        # The library, on the other hand, no longer hands this ad out.
        refused = self.client.post(f"/api/v1/generation/asset-versions/{asset_id}/download-intent", headers=self.headers())
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "ads_not_exportable"))
        self.assertIn("rejected", [r["code"] for r in refused.json()["params"]["ads"][0]["reasons"]])

    def test_the_review_of_a_passed_ad_names_the_pass_and_any_other_the_check_before_download(self):
        passed = {"en-US": "Recorded from the ad's automatic check, the look-together check and the user's pass.",
                  "zh-CN": "按这张广告的自动检查、“一起看”的检查和用户的通过记录。"}
        checked = {"en-US": "Recorded from the ad's automatic check, the look-together check and the check before download.",
                   "zh-CN": "按这张广告的自动检查、“一起看”的检查和下载前核对记录。"}
        start = self.start
        for language in ("en-US", "zh-CN"):
            self.context = self._make_context()
            with self.subTest(language), patch.object(self, "start", partial(start, strategy_language=language)):
                project = self.finished_and_verified()
                ids = {cid: self.ads(project)[cid]["asset_version_id"] for cid in ("c1_1", "c1_2", "c2_1", "c2_2")}
                # c1_1 by the new command, the others by the old one; c2_2's pass is taken back once the round is frozen.
                self.pass_ads(project, "c1_2", "c2_1")
                for combination_id in ("c1_1", "c2_2"):
                    self.pass_as_the_page_does(project, ids[combination_id])
                test = self.start_ladder(project)
                self.answer_checks(test)
                self.pass_ads(project, "c2_2", decision="rejected")
                self.package_test(test)
                records = self.review_records(test["current_round_id"])
                self.assertEqual({asset_id: record.findings_json["note"] for asset_id, record in records.items()},
                                 {ids["c1_1"]: passed[language], **{ids[cid]: checked[language] for cid in ("c1_2", "c2_1", "c2_2")}})

    def pass_as_the_page_does(self, project, asset_version_id):
        ad = next(ad for ad in self.client.get(f"/api/v1/marketing/ideas/{project['id']}/review").json()["ads"]
                  if ad["asset_version_id"] == asset_version_id)
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{asset_version_id}/pass", headers=self.headers(),
                                    json={"notice": "pass_is_check", "copy_hash": ad["copy_hash"], "check_id": ad["check_id"]})
        self.assertEqual(response.status_code, 200, response.text)


class LadderFrozenBeforeTheSwitchTests(LadderFixtures, PaidPhotoFixtures):
    def test_a_round_keeps_its_package_with_an_ad_nobody_passed_since(self):
        """A round frozen before passing was checking: one of its ads left on the check of an earlier version of it, as it
        could then. Turning the switch on takes that ad out of every other way out, not out of the round (#380)."""
        project = self.finished("byok")
        self.decide(project, photo_ids=[photo["photo_id"] for photo in project["photos"]], fact_ids=["f1", "f2"])
        self.crop(project, "c1_1")
        self.drain(job_types=("marketing.image_edit",))
        self.start_checks(project, "byok")
        self.run_checks(project, AsyncMock(side_effect=lambda provider, model, credential, inputs, images:
                                           check_report(inputs)))
        edited, = self.by_origin(project, "image_edit")
        asset_id = edited["asset_version_id"]
        self.assertEqual((self.ads(project)["c1_1"]["asset_version_id"], edited["status"]), (asset_id, "exportable"))
        self.pass_ads(project, "c1_1", "c2_1")
        test = self.start_ladder(project)
        self.answer_checks(test)
        round_id = test["current_round_id"]

        patcher = patch.object(config, "PASS_IS_CHECK_ENABLED", True)
        patcher.start()
        self.addCleanup(patcher.stop)
        ads = self.ads(project)
        self.assertEqual([(ads[cid]["status"], [r["code"] for r in ads[cid]["reasons"]]) for cid in ("c1_1", "c2_1")],
                         [("draft", ["not_passed"]), ("exportable", [])])
        refused = self.client.post(f"/api/v1/generation/asset-versions/{asset_id}/download-intent", headers=self.headers())
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "ads_not_exportable"))
        quote = self.ladder_quote(project)
        self.assertEqual((quote["available"], [(ad["asset_version_id"], [r["code"] for r in ad["reasons"]]) for ad in quote["not_exportable"]]),
                         (False, [(asset_id, ["not_passed"])]))

        self.assertEqual(self.package_test(test)["handoff_state"], "queued")
        [handoff_id] = self.handoff_ids(round_id)
        self.assertIn(asset_id, [e["asset_version_id"] for e in self.round_read(round_id)["handoff"]["entries"]])
        self.exported(handoff_id)
        link = self.client.post(f"/api/v1/marketing/rounds/{round_id}/download-intent", headers=self.headers())
        self.assertEqual(link.status_code, 201, link.text)


class LadderAttributionSettingTests(LadderRoundFixtures):
    """#320: every round of a ladder test checks Meta's attribution setting column against the round's window."""
    SETTING = "Attribution setting"
    ONE_DAY = "1-day click"
    SEVEN_DAY = "7-day click or 1-day view"

    def orders_issues(self, test_id, round_id, setting):
        """The test's own report preview of an orders round whose export names ``setting``; its issues."""
        row = self.round_row(round_id)
        text = f"date,ad_id,spend,impressions,clicks,purchases,purchase_value,{self.SETTING}\n" + "".join(
            f"{day},{b['ad_id']},{10 + index},10000,100,10,300,{setting}\n"
            for index, day in enumerate(days(date(2025, 1, 1), 7)) for b in row["bindings"])
        body = self.csv(row, csv_text=text)
        preview = self.client.post(f"/api/v1/marketing/tests/{test_id}/rounds/{round_id}/report/preview",
                                   headers=self.headers(row["revision"]), json={**body, "source_mode": "customer_file"})
        self.assertEqual(preview.status_code, 201, preview.text)
        return preview.json()["issues"]

    def test_an_orders_round_of_a_ladder_names_a_one_day_click_export(self):
        test_id, row = self.bound_test()
        self.make_ladder(test_id)
        issues = self.orders_issues(test_id, row["id"], self.ONE_DAY)
        self.assertEqual({i["code"] for i in issues}, {"row_attribution_mismatch"})
        self.assertEqual(issues[0]["params"], {"expected": self.SEVEN_DAY, "found": self.ONE_DAY})

    def test_a_ctr_round_of_a_ladder_names_a_seven_day_export(self):
        test_id, row = self.adds_round()
        with tenant_session(self.context) as session:  # adds to cart not tracked: judged by click-through rate
            record = session.get(MarketingRoundRecord, row["id"])
            snapshot = record.snapshot_json
            plan = {**snapshot["plan"], "rules": {**snapshot["plan"]["rules"], "business_metric": "ctr", "threshold": "0.01"}}
            record.snapshot_json = {**snapshot, "plan": plan, "plan_hash": digest(plan)}
        self.make_ladder(test_id)
        preview, _ = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7), attribution=self.SEVEN_DAY)
        self.assertEqual({i["code"] for i in preview["issues"]}, {"row_attribution_mismatch"})
        self.assertEqual(preview["issues"][0]["params"], {"expected": self.ONE_DAY, "found": self.SEVEN_DAY})

    def test_a_round_not_in_a_ladder_does_not_read_the_setting(self):
        test_id, row = self.bound_test()
        issues = self.orders_issues(test_id, row["id"], self.ONE_DAY)
        self.assertNotIn("row_attribution_mismatch", {i["code"] for i in issues})
