"""The next round of a ladder test (#320): what it compares, what it costs and whether it can start.

Each ladder here runs through the real endpoints on the ads a Controlled Mock first batch made for Acme Charge
Home (``tests.test_marketing_ideas_export``): claim a1 is told two ways (c1_1, c1_2), so are a2 (c2_1, c2_2) and
a3 (c3_1, c3_2). Its first round starts on 2025-01-01 for 7 days, its package is made, each of its ads is matched
to a Meta ad, a 7-day report is confirmed and the round is evaluated. No paid call is made.
"""
import unittest
from copy import deepcopy
from datetime import date
from decimal import Decimal

from sqlalchemy import func, select

from app.marketing.ad_tests_contracts import MarketingLadderRoundAnswers, MarketingLadderRoundQuote
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AuditEventRecord, new_id
from app.entitlements.cost_models import SpendReservationRecord
from app.marketing import ad_test_plans, ladder_rounds
from app.marketing.ai_qc_models import MarketingAIQCRecord
from app.marketing.ideas_contracts import Ideas
from app.marketing.models import MarketingProjectRecord, MarketingRevisionRecord
from app.marketing.service import MarketingError
from app.marketing.workflow_models import MarketingCreativeReuseRecord, MarketingRoundRecord
from tests.test_marketing_adds_to_cart import AddsToCartRoundFixtures
from tests.test_marketing_ladder import ladder_row
from tests.test_marketing_ladder_read import LadderReading
from tests.test_marketing_ladder_start import LadderFixtures
from tests.test_marketing_test_schedule import ScheduleFixtures, days

#: The passed ads of the first round: both ways of telling claims a1 and a2.
CLAIMS_AB = ("c1_1", "c1_2", "c2_1", "c2_2")
#: The Meta ad account ``csv()`` reports for.
ACCOUNT = "act_123"


class NextRoundFixtures(LadderReading, LadderFixtures):
    round_row = ScheduleFixtures.round_row
    evaluate = ScheduleFixtures.evaluate
    adds_report = AddsToCartRoundFixtures.adds_report

    def started(self, passed=CLAIMS_AB, *, mode="mock", **answers) -> tuple[dict, dict]:
        """A ladder of the Acme Charge Home ads ``passed``, its first round from 2025-01-01 for 7 days."""
        project = self.exportable(mode)
        self.pass_ads(project, *passed)
        return self.start_ladder(project, start_date="2025-01-01", **answers), project

    def deliver(self, test_id, adds_by_combination: dict[str, str]) -> dict:
        """The test's current round played out: its checks answered and package made, each package entry matched
        to its own Meta ad, a report of the round's days confirmed in which each Meta ad adds to cart
        ``adds_by_combination[its combination]`` times a day (4 when not named), and the round evaluated."""
        test = self.client.get(f"/api/v1/marketing/tests/{test_id}").json()
        self.answer_checks(test)
        self.package_test(test)
        self.drain(job_types=("marketing.export",))
        row = self.round_row(test["current_round_id"])
        entries = {f"{row['ordinal']}{n:03d}": entry for n, entry in enumerate(row["handoff"]["entries"], 1)}
        response = self.client.post(
            f"/api/v1/marketing/tests/{test_id}/rounds/{row['id']}/bindings", headers=self.headers(row["revision"]),
            json={"ad_account_id": ACCOUNT, "bindings": [{"ad_id": ad, "entry_id": e["entry_id"]} for ad, e in entries.items()]})
        self.assertEqual(response.status_code, 200, response.text)
        start, end = date.fromisoformat(row["start_date"]), date.fromisoformat(row["end_date"])
        _, confirmed = self.adds_report(test_id, row["id"], days(start, (end - start).days + 1),
                                        {ad: adds_by_combination.get(e["combination_id"], "4") for ad, e in entries.items()})
        self.assertEqual(confirmed, 200)
        self.evaluate(row["id"])
        return self.round_row(row["id"])

    def claims_round(self, adds_by_claim: dict[str, str], *, mode="mock", passed=CLAIMS_AB, **answers) -> tuple[dict, dict]:
        """``started()`` and its claims round delivered: each Meta ad of a claim named in ``adds_by_claim`` adds
        that many a day, the others 4. ``answers`` change the ladder's (``media_budget``, ``max_small_rounds``)."""
        test, project = self.started(passed, mode=mode, **answers)
        plan = self.round_row(test["current_round_id"])["snapshot"]["plan"]
        self.deliver(test["id"], {c["id"]: adds_by_claim[c["angle_id"]] for c in plan["combinations"]
                                  if c["angle_id"] in adds_by_claim})
        return test, project

    def round_quote(self, test_id, expect=200, **answers) -> dict:
        query = {"kind": "expressions", "round_budget": "200", "duration_days": 7, "start_date": "2025-02-01", **answers}
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder/round-quote",
                                   params={key: value for key, value in query.items() if value is not None})
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingLadderRoundQuote.model_validate(response.json())
            self.assertNotIn("etag", response.headers)
        return response.json()

    def language(self, project) -> str:
        return self.read_ideas(project)["ideas"]["strategy_language"]


class NextRoundQuoteTests(NextRoundFixtures):
    def test_after_a_claim_wins_its_ways_of_telling_are_quoted(self):
        test, project = self.claims_round({"a1": "20"})
        quote, ads, read = self.round_quote(test["id"]), self.ads(project), self.ladder(test["id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["not_exportable"], quote["not_passed"]),
                         (True, None, [], []))
        self.assertEqual((quote["kind"], quote["element"], quote["compares"], quote["metric"], quote["attribution_window"],
                          quote["attribution_lag_days"], quote["ordinal"], quote["execution_mode"], quote["test_revision"]),
                         ("expressions", None, "expressions", "cost_per_add_to_cart", "1d_click", 2, 2, "mock", 1))
        self.assertEqual([(s["angle_id"], s["combination_ids"], s["asset_version_ids"]) for s in quote["subjects"]],
                         [("a1", [c], [ads[c]["asset_version_id"]]) for c in ("c1_1", "c1_2")])
        self.assertEqual(len({s["expression_id"] for s in quote["subjects"]}), 2)
        one_image = ad_test_plans.LADDER_TEXT[self.language(project)]["expressions"]["one_image"]
        self.assertEqual([t for t in quote["limitations"] if t in {one_image.format(expression=s["title"])
                                                                   for s in quote["subjects"]}],
                         [one_image.format(expression=s["title"]) for s in quote["subjects"]])
        [won] = [g for g in read["rounds"][0]["groups"] if g["outcome"] == "won"]
        cost = Decimal(won["spend"]) / Decimal(won["adds_to_cart"])
        self.assertEqual((quote["estimate_source"], quote["estimated_cost"]), ("last_round", ad_test_plans.money(cost)))
        self.assertEqual([(s["budget"], s["expected"]) for s in quote["subjects"]], [("100.00", int(100 / cost))] * 2)
        self.assertEqual((quote["min_adds_to_cart"], quote["min_purchases"], quote["tier"], quote["target_cost"],
                          quote["round_budget"], quote["currency"], quote["duration_days"]),
                         (20, None, "enough", "40.00", "200.00", "USD", 7))
        self.assertEqual((quote["start_date"], quote["end_date"], quote["conclusion_date"], quote["account_timezone"]),
                         ("2025-02-01", "2025-02-07", "2025-02-10", "UTC"))
        self.assertEqual(quote["cap"], read["cap"])
        self.assertEqual((quote["checks"]["available"], quote["checks"]["quantity"]), (True, 2))
        self.assertIn("2", quote["question"])

    def test_without_a_winner_the_ways_of_telling_are_not_available(self):
        test, _ = self.claims_round({})
        first = self.ladder(test["id"])["rounds"][0]
        self.assertEqual((first["result"], first["top_two"]), ("no_conclusion", [g["id"] for g in first["groups"]]))
        ways = self.round_quote(test["id"])
        self.assertEqual((ways["available"], ways["unavailable_reason"], ways["subjects"]),
                         (False, "step_not_available", []))
        rerun = self.round_quote(test["id"], kind="rerun_top_two")
        self.assertEqual((rerun["available"], rerun["compares"], rerun["metric"], rerun["ordinal"]),
                         (True, "claims", "cost_per_add_to_cart", 2))
        # The two groups as the first round froze them: their names, combinations and images.
        self.assertEqual([(s["title"], s["combination_ids"], sorted(s["asset_version_ids"])) for s in rerun["subjects"]],
                         [(g["label"], g["combination_ids"], sorted(a["asset_version_id"] for a in g["ads"]))
                          for g in first["groups"]])
        spend = sum(Decimal(g["spend"]) for g in first["groups"])
        adds = sum(Decimal(g["adds_to_cart"]) for g in first["groups"])
        self.assertEqual((rerun["estimate_source"], rerun["estimated_cost"]), ("last_round", ad_test_plans.money(spend / adds)))
        elements = self.round_quote(test["id"], kind="elements", element="scene")
        self.assertEqual((elements["available"], elements["unavailable_reason"], elements["compares"], elements["metric"],
                          elements["attribution_window"], elements["min_purchases"]),
                         (False, "step_not_available", "elements", "cpa", "7d_click_1d_view", 20))

    def test_new_claims_bring_the_top_two_and_the_claims_never_tested(self):
        test, project = self.claims_round({})
        none = self.round_quote(test["id"], kind="new_claims")
        self.assertEqual((none["available"], none["unavailable_reason"]), (False, "no_new_claims"))
        self.pass_ads(project, "c3_1")
        quote, ads = self.round_quote(test["id"], kind="new_claims"), self.ads(project)
        self.assertEqual((quote["available"], quote["compares"], quote["ordinal"]), (True, "claims", 2))
        self.assertEqual([(s["angle_id"], s["expression_id"], sorted(s["asset_version_ids"])) for s in quote["subjects"]],
                         [("a1", None, sorted(ads[c]["asset_version_id"] for c in ("c1_1", "c1_2"))),
                          ("a2", None, sorted(ads[c]["asset_version_id"] for c in ("c2_1", "c2_2"))),
                          ("a3", None, [ads["c3_1"]["asset_version_id"]])])
        self.assertEqual(quote["estimate_source"], "last_round")

    def test_a_lost_claim_is_not_carried_into_new_claims(self):
        test, _ = self.claims_round({"a1": "20", "a2": "20"}, passed=(*CLAIMS_AB, "c3_1", "c3_2"))
        first = self.ladder(test["id"])["rounds"][0]
        outcome = {g["combination_ids"][0][:2]: g["outcome"] for g in first["groups"]}
        self.assertEqual((first["result"], outcome["c3"]), ("no_conclusion", "lost"))
        quote = self.round_quote(test["id"], kind="new_claims")
        # Every claim was in the first round, so none is new; the best two are still the groups it names.
        self.assertEqual((quote["unavailable_reason"], [s["angle_id"] for s in quote["subjects"]]),
                         ("no_new_claims", ["a1", "a2"]))

    def test_an_ad_of_the_winning_claim_that_may_not_be_exported_is_named(self):  # Review Focus 3
        test, project = self.claims_round({"a1": "20"})
        ads = self.ads(project)
        with tenant_session(self.context) as session:  # c1_2's copy changed since: its image is no longer this ad
            row = session.get(MarketingProjectRecord, project["id"])
            ideas_json = deepcopy(row.ideas_json)
            next(c for c in ideas_json["combinations"] if c["id"] == "c1_2")["headline"] = "Charge on your schedule"
            row.ideas_json = ideas_json
        quote = self.round_quote(test["id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (False, "ads_not_exportable"))
        [refused] = quote["not_exportable"]
        self.assertEqual((refused["asset_version_id"], refused["status"]), (ads["c1_2"]["asset_version_id"], "needs_redo"))
        self.assertIn("ideas_changed", [reason["code"] for reason in refused["reasons"]])
        self.assertEqual([s["asset_version_ids"] for s in quote["subjects"]],
                         [[ads["c1_1"]["asset_version_id"]], [ads["c1_2"]["asset_version_id"]]])

    def test_a_round_over_the_remaining_budget_says_how_much_is_left(self):  # Review Focus 5
        test, _ = self.claims_round({"a1": "20"}, media_budget="500")
        cap = self.ladder(test["id"])["cap"]
        left = Decimal(cap["remaining_budget"])
        self.assertTrue(0 < left < Decimal("500"), cap)
        over = self.round_quote(test["id"], round_budget=str(left + Decimal("0.01")))
        self.assertEqual((over["available"], over["unavailable_reason"], over["cap"], over["round_budget"]),
                         (False, "ladder_budget_short", cap, ad_test_plans.money(left + Decimal("0.01"))))
        exact = self.round_quote(test["id"], round_budget=str(left))
        self.assertEqual((exact["available"], exact["unavailable_reason"], exact["round_budget"]),
                         (True, None, cap["remaining_budget"]))

    def test_rounds_used_up_are_refused_before_the_budget(self):
        test, _ = self.claims_round({"a1": "20"}, max_small_rounds=1)
        quote = self.round_quote(test["id"], round_budget="100000")
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["cap"]["remaining_rounds"]),
                         (False, "ladder_rounds_used_up", 0))

    def test_the_round_must_be_evaluated_and_current(self):
        test, _ = self.started()
        fresh = self.round_quote(test["id"])
        self.assertEqual((fresh["available"], fresh["unavailable_reason"], fresh["subjects"]),
                         (False, "round_not_evaluated", []))
        row = self.deliver(test["id"], {"c1_1": "20", "c1_2": "20"})
        self.assertTrue(self.round_quote(test["id"])["available"])
        self.adds_report(test["id"], row["id"], days(date(2025, 1, 1), 7))  # a report after the evaluation
        self.assertEqual(self.round_quote(test["id"])["unavailable_reason"], "round_not_evaluated")

    def test_an_ended_ladder_has_no_next_round(self):
        test, _ = self.claims_round({"a1": "20"})
        self.close(test["current_round_id"])
        quote = self.round_quote(test["id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (False, "ladder_ended"))

    def test_quoting_writes_nothing(self):
        test, project = self.claims_round({"a1": "20"})
        workspace = self.context.workspace_id

        def counts():
            with tenant_session(self.context) as session:
                tally = lambda record: session.scalar(select(func.count()).select_from(record).where(  # noqa: E731
                    record.workspace_id == workspace))
                return (session.get(MarketingProjectRecord, test["id"]).revision,
                        session.get(MarketingProjectRecord, project["id"]).revision,
                        *(tally(record) for record in (MarketingRoundRecord, MarketingRevisionRecord,
                                                       MarketingCreativeReuseRecord, MarketingAIQCRecord,
                                                       SpendReservationRecord, AuditEventRecord)))
        before = counts()
        for kind in ("expressions", "rerun_top_two", "new_claims"):
            self.round_quote(test["id"], kind=kind)
        self.round_quote(test["id"], kind="elements", element="scene")
        self.assertEqual(counts(), before)

    def test_the_hash_covers_the_test_the_ideas_the_ads_and_the_answers(self):
        test, project = self.claims_round({})
        self.pass_ads(project, "c3_1")
        first = self.round_quote(test["id"], kind="new_claims")
        self.assertTrue(first["available"])
        self.assertEqual(self.round_quote(test["id"], kind="new_claims")["quote_hash"], first["quote_hash"])
        for change in ({"round_budget": "201"}, {"duration_days": 8}, {"start_date": "2025-02-02"},
                       {"kind": "rerun_top_two"}):
            with self.subTest(change=change):
                self.assertNotEqual(self.round_quote(test["id"], **{"kind": "new_claims", **change})["quote_hash"],
                                    first["quote_hash"])
        self.pass_ads(project, "c3_2")  # one more passed image of a new claim
        self.assertNotEqual(self.round_quote(test["id"], kind="new_claims")["quote_hash"], first["quote_hash"])
        self.pass_ads(project, "c3_2", decision="rejected")
        self.assertEqual(self.round_quote(test["id"], kind="new_claims")["quote_hash"], first["quote_hash"])
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, test["id"]).revision += 1
        moved = self.round_quote(test["id"], kind="new_claims")
        self.assertEqual(moved["test_revision"], 2)
        self.assertNotEqual(moved["quote_hash"], first["quote_hash"])


class NextRoundQuoteAccessTests(NextRoundFixtures):
    def quote_status(self, test_id):
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder/round-quote",
                                   params={"kind": "expressions", "round_budget": "200", "duration_days": 7})
        body = response.json()
        return response.status_code, body.get("code"), body.get("detail")

    def test_another_workspace_reads_the_quote_as_a_missing_test(self):
        test, project = self.claims_round({"a1": "20"})
        other = self._make_context()
        self.use(other)
        theirs, missing = self.quote_status(test["id"]), self.quote_status(new_id("mp"))
        self.assertEqual(theirs, missing)
        self.assertEqual(theirs[:2], (404, "marketing_test_not_found"))
        self.use(self.context)
        step_two, _ = self.make_test(source=project["id"], freeze=False)
        self.assertEqual(self.quote_status(step_two)[:2], (404, "marketing_ladder_not_found"))
        self.assertTrue(self.round_quote(test["id"])["available"])

    def test_an_element_is_chosen_for_an_elements_round_only(self):
        # The answers are read before the test: a missing test is enough to see them refused.
        missing = new_id("mp")
        for answers in ({"kind": "elements"}, {"kind": "expressions", "element": "scene"},
                        {"kind": "elements", "element": "colour"}, {"kind": "climb"}, {"duration_days": 6},
                        {"round_budget": "0"}, {"something": "else"}):
            with self.subTest(answers=answers):
                self.round_quote(missing, 422, **answers)
        self.assertEqual(self.round_quote(missing, 404, kind="elements", element="scene")["code"],
                         "marketing_test_not_found")


def kept(asset_version_id, combination_id):
    angles = {"c1": ("a1", "e1"), "c1s1": ("a1", "e1"), "c1s2": ("a1", "e1"), "c1h1": ("a1", "e1"),
              "c1h2": ("a1", "e1"), "c2": ("a1", "e2"), "c3": ("a2", "e3")}
    angle, expression = angles[combination_id]
    return ad_test_plans.KeptAd(asset_version_id=asset_version_id, combination_id=combination_id, angle_id=angle,
                                expression_id=expression, intent_hash=asset_version_id.ljust(64, "0"),
                                execution_mode="mock")


class ElementGroupingTests(unittest.TestCase):
    """An elements round's groups, without a second round (its quote through the endpoint comes with #320's start)."""

    def test_the_original_is_the_frozen_images_and_each_version_one_combination_of_the_element(self):
        doc = Ideas.model_validate(ladder_row().ideas_json)
        original = [kept("av_o1", "c1"), kept("av_o2", "c1")]
        passed = [*original, kept("av_o3", "c1"), kept("av_s1", "c1s1"), kept("av_s1b", "c1s1"), kept("av_s2", "c1s2"),
                  kept("av_h1", "c1h1"), kept("av_e2", "c2"), kept("av_a2", "c3")]
        scene = ladder_rounds.element_items(doc, original, passed, "scene")
        self.assertEqual([(i["title"], i["angle_id"], i["expression_id"], i["combination_ids"], i["asset_version_ids"])
                          for i in scene],
                         [("Original", "a1", "e1", ["c1"], ["av_o1", "av_o2"]),
                          ("Scene (background): driveway", "a1", "e1", ["c1s1"], ["av_s1", "av_s1b"]),
                          ("Scene (background): garage", "a1", "e1", ["c1s2"], ["av_s2"])])
        headline = ladder_rounds.element_items(doc, original, passed, "headline")
        self.assertEqual([(i["title"], i["combination_ids"]) for i in headline],
                         [("Original", ["c1"]), ("Headline: Charge on the go", ["c1h1"])])
        self.assertEqual([i["title"] for i in ladder_rounds.element_items(doc, original, passed, "person")], ["Original"])

    def test_without_an_original_still_in_the_ideas_there_are_no_groups(self):
        row = ladder_row()
        row.ideas_json["combinations"] = [c for c in row.ideas_json["combinations"] if c["id"] != "c1"]
        doc = Ideas.model_validate(row.ideas_json)
        self.assertEqual(ladder_rounds.element_items(doc, [kept("av_o1", "c1")], [kept("av_s1", "c1s1")], "scene"), [])


class NextRoundAnswersTests(unittest.TestCase):
    def test_an_elements_round_names_its_element_and_no_other_round_does(self):
        base = {"round_budget": "200", "duration_days": 7}
        self.assertEqual(MarketingLadderRoundAnswers(kind="elements", element="person", **base).element, "person")
        self.assertIsNone(MarketingLadderRoundAnswers(kind="rerun_top_two", **base).element)
        for answers in ({"kind": "elements"}, {"kind": "new_claims", "element": "headline"}):
            with self.subTest(answers=answers), self.assertRaises(ValueError):
                MarketingLadderRoundAnswers(**answers, **base)

    def test_each_reason_a_quote_gives_refuses_a_start_with_the_same_code(self):
        for reason in ladder_rounds.UNAVAILABLE:
            quoted = {"unavailable_reason": reason, "not_exportable": [], "not_passed": ["av_1"], "plan_error": "x",
                      "checks": {"unavailable_reason": "y"}, "round_budget": "2.00",
                      "cap": {"remaining_budget": "1.00", "remaining_rounds": 0, "max_small_rounds": 3}}
            with self.subTest(reason=reason), self.assertRaises(MarketingError) as caught:
                ladder_rounds.refuse(quoted)
            self.assertEqual((caught.exception.code, caught.exception.status), (reason, 409))
