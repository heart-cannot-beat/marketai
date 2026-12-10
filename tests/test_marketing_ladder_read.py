"""Reading a ladder test (#319): each round's outcome, what may follow, the cap and the ads rejected after the start."""
import json
from datetime import date, timedelta

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import new_id
from app.marketing.ad_tests_contracts import MarketingClaimResults, MarketingLadder
from app.marketing.models import MarketingProjectRecord
from app.marketing.workflow_models import MarketingRoundRecord
from tests.test_marketing_ladder_start import LadderFixtures, LadderRoundFixtures
from tests.test_marketing_test_schedule import days


class LadderReading:
    def ladder(self, test_id) -> dict:
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder")
        self.assertEqual(response.status_code, 200, response.text)
        MarketingLadder.model_validate(response.json())
        return response.json()


class LadderReadFixtures(LadderReading, LadderRoundFixtures):
    def evaluated_ladder(self, adds_by_group: dict[str, str]) -> tuple[str, dict]:
        """adds_round() made a ladder and evaluated on 7 days of report: each Meta ad of a group named in
        adds_by_group adds that many a day, the others 4 (bound_test(): mock, plan cap 300, 91 spent an ad)."""
        test_id, row = self.adds_round()
        self.make_ladder(test_id)
        group_of = {c: g["id"] for g in row["snapshot"]["plan"]["groups"] for c in g["combination_ids"]}
        entry_group = {e["entry_id"]: group_of[e["combination_id"]] for e in row["handoff"]["entries"]}
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7),
                         {b["ad_id"]: adds_by_group.get(entry_group[b["entry_id"]], "4") for b in row["bindings"]})
        self.evaluate(row["id"])
        return test_id, row


class LadderReadTests(LadderReadFixtures):
    def test_a_claim_separated_by_adds_wins_and_ways_of_telling_come_next(self):
        test_id, row = self.evaluated_ladder({"g1": "20"})
        found = self.ladder(test_id)
        [first] = found["rounds"]
        self.assertEqual((first["compares"], first["metric"], first["attribution_window"], first["result"],
                          first["why_not_separated"], first["current"], first["top_two"]),
                         ("claims", "cost_per_add_to_cart", "1d_click", "winner", None, True, ["g1"]))
        self.assertEqual([(g["id"], g["outcome"], g["spend"], g["adds_to_cart"], g["estimate"], len(g["ads"]))
                          for g in first["groups"]],
                         [("g1", "won", "182.00", "280", "0.650000000000", 2),
                          ("g2", "lost", "273.00", "84", "3.250000000000", 3)])
        self.assertEqual((found["next_steps"], found["recommended_step"]), (["expressions", "end"], "expressions"))
        self.assertEqual((found["standing"]["kind"], [g["id"] for g in found["standing"]["groups"]]), ("leading", ["g1"]))
        self.assertEqual(found["cap"], {"media_budget": "300.00", "max_small_rounds": 3, "spent": "455.00",
                                        "remaining_budget": "0.00", "rounds_used": 1, "remaining_rounds": 2})
        self.assertEqual((found["current_round_id"], found["execution_mode"], found["ended"], found["target_cost"]),
                         (row["id"], "mock", False, "30.00"))
        self.assertNotIn("meets_goal", json.dumps(found))

    def test_even_adds_end_the_round_without_a_winner(self):
        test_id, _ = self.evaluated_ladder({})
        found = self.ladder(test_id)
        [first] = found["rounds"]
        self.assertEqual((first["result"], first["why_not_separated"]), ("no_conclusion", "overlapping"))
        self.assertEqual([(g["outcome"], g["estimate"]) for g in first["groups"]],
                         [("retry_later", "3.250000000000")] * 2)
        self.assertEqual(first["top_two"], ["g1", "g2"])
        self.assertEqual((found["next_steps"], found["recommended_step"]), (["rerun_top_two", "new_claims", "end"], None))
        self.assertEqual(found["standing"], {"kind": "none", "metric": None, "groups": []})

    def test_a_claim_short_of_adds_says_how_many_are_missing(self):
        test_id, _ = self.evaluated_ladder({"g1": "1"})
        found = self.ladder(test_id)
        [first] = found["rounds"]
        g1, g2 = first["groups"]
        self.assertEqual((g1["outcome"], g1["remaining"], g1["reason_codes"], g1["estimate"]),
                         ("not_yet", 6, ["insufficient_adds_to_cart"], None))
        self.assertEqual(g2["outcome"], "retry_later")
        # A group short of data still ranks, after those with an estimate, by its own numbers (#320 ruling 2).
        self.assertEqual((first["why_not_separated"], first["top_two"]), ("short_of_data", ["g2", "g1"]))
        self.assertEqual((found["next_steps"], found["recommended_step"]), (["rerun_top_two", "new_claims", "end"], None))

    def test_a_report_after_the_evaluation_leaves_only_the_end(self):
        test_id, row = self.evaluated_ladder({"g1": "20"})
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
        found = self.ladder(test_id)
        [first] = found["rounds"]
        self.assertEqual((first["result"], first["current"]), ("winner", False))
        self.assertEqual((found["next_steps"], found["recommended_step"]), (["end"], None))


class LadderStartedReadTests(LadderReading, LadderFixtures):
    def started(self):
        project = self.exportable()
        self.pass_ads(project, "c1_1", "c1_2", "c2_1")
        test = self.start_ladder(project)
        return project, test

    def test_a_started_ladder_has_no_result_and_can_only_end(self):
        _, test = self.started()
        response = self.client.get(f"/api/v1/marketing/tests/{test['id']}/ladder")
        self.assertEqual(response.headers["etag"], '"1"')
        found = self.ladder(test["id"])
        [first] = found["rounds"]
        self.assertEqual((first["result"], first["evaluation_id"], first["groups"], first["top_two"],
                          first["qc_changed_after_start"], first["changed_ads"], first["current"]),
                         (None, None, [], [], [], [], False))
        self.assertEqual(date.fromisoformat(first["result_date"]) - date.fromisoformat(first["end_date"]), timedelta(days=3))
        self.assertEqual((found["next_steps"], found["recommended_step"]), (["end"], None))
        self.assertEqual(found["cap"], {"media_budget": "3600.00", "max_small_rounds": 3, "spent": "0.00",
                                        "remaining_budget": "3600.00", "rounds_used": 1, "remaining_rounds": 2})
        self.assertEqual((found["adds_to_cart_tracked"], found["target_cost"]), (True, "40.00"))

    def test_an_ad_rejected_after_the_start_is_listed_until_it_passes_again(self):
        project, test = self.started()
        version = self.ads(project)["c2_1"]["asset_version_id"]
        self.pass_ads(project, "c2_1", decision="rejected")
        [first] = self.ladder(test["id"])["rounds"]
        [change] = first["qc_changed_after_start"]
        self.assertEqual((change["asset_version_id"], change["reasons"]), (version, ["unusable"]))
        self.assertTrue(change["recorded_at"])
        self.pass_ads(project, "c2_1")
        [first] = self.ladder(test["id"])["rounds"]
        self.assertEqual(first["qc_changed_after_start"], [])


class LadderReadAccessTests(LadderReadFixtures):
    def ladder_status(self, test_id):
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder")
        body = response.json()
        return response.status_code, body.get("code"), body.get("detail")

    def test_a_test_of_kept_ads_is_not_a_ladder(self):
        test_id, _ = self.bound_test()
        status, code, _ = self.ladder_status(test_id)
        self.assertEqual((status, code), (404, "marketing_ladder_not_found"))

    def test_another_workspace_reads_a_ladder_as_a_missing_test(self):
        test_id, _ = self.evaluated_ladder({"g1": "20"})
        other = self._make_context()
        self.use(other)
        theirs, missing = self.ladder_status(test_id), self.ladder_status(new_id("mp"))
        self.assertEqual(theirs, missing)
        self.assertEqual(theirs[:2], (404, "marketing_test_not_found"))
        self.use(self.context)
        self.assertEqual(self.ladder_status(self.confirmed()["id"])[:2], (404, "marketing_test_not_found"))


class ClaimResultsTests(LadderReadFixtures):
    def claim_results(self, project_id) -> dict:
        response = self.client.get(f"/api/v1/marketing/ideas/{project_id}/claim-results")
        self.assertEqual(response.status_code, 200, response.text)
        MarketingClaimResults.model_validate(response.json())
        return response.json()

    def source_of(self, test_id) -> str:
        with tenant_session(self.context) as session:
            return session.get(MarketingProjectRecord, test_id).source_project_id

    def test_each_claim_says_how_it_did_and_the_newest_test_comes_first(self):
        test_id, row = self.evaluated_ladder({"g1": "20"})
        ideas_id = self.source_of(test_id)
        self.assertEqual(self.claim_results(ideas_id), {"project_id": ideas_id, "claims": [
            {"angle_id": "a1", "rounds": [{"test_id": test_id, "round_id": row["id"], "ordinal": 1, "outcome": "won"}]},
            {"angle_id": "a2", "rounds": [{"test_id": test_id, "round_id": row["id"], "ordinal": 1, "outcome": "lost"}]}]})
        later, later_round = self.make_test(source=ideas_id)
        self.make_ladder(later)
        [a1, _] = self.claim_results(ideas_id)["claims"]
        self.assertEqual([(r["test_id"], r["round_id"], r["outcome"]) for r in a1["rounds"]],
                         [(later, later_round, None), (test_id, row["id"], "won")])

    def test_tests_of_kept_ads_and_rounds_that_do_not_compare_claims_are_not_listed(self):
        test_id, row = self.bound_test()
        ideas_id = self.source_of(test_id)
        self.assertEqual(self.claim_results(ideas_id)["claims"], [])
        self.make_ladder(test_id)
        with tenant_session(self.context) as session:
            record = session.get(MarketingRoundRecord, row["id"])
            snapshot = record.snapshot_json
            record.snapshot_json = {**snapshot, "plan": {**snapshot["plan"], "stage": "match_expressions"}}
        self.assertEqual(self.claim_results(ideas_id)["claims"], [])


class ClaimResultsAccessTests(LadderReadFixtures):
    def claim_status(self, project_id):
        response = self.client.get(f"/api/v1/marketing/ideas/{project_id}/claim-results")
        body = response.json()
        return response.status_code, body.get("code"), body.get("detail")

    def test_another_workspace_and_other_projects_read_as_missing_ideas(self):
        test_id, _ = self.evaluated_ladder({"g1": "20"})
        with tenant_session(self.context) as session:
            ideas_id = session.get(MarketingProjectRecord, test_id).source_project_id
        other = self._make_context()
        self.use(other)
        theirs, missing = self.claim_status(ideas_id), self.claim_status(new_id("mp"))
        self.assertEqual(theirs, missing)
        self.assertEqual(theirs[:2], (404, "marketing_project_not_found"))
        self.use(self.context)
        self.assertEqual(self.claim_status(test_id), missing)
        self.assertEqual(self.claim_status(self.confirmed()["id"]), missing)
