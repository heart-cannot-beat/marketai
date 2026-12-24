"""What a product's Results view reads (ads-first step 3 design §5.2, #421): ``get_marketing_product_conclusion``.

Every number comes from a round's latest evaluation and nothing is worked out again, so these tests compare the
read with the test page's own read of the same round and with the evaluation as stored. Reading evaluates
nothing and writes nothing.

The ladders are the Acme Charge Home ones of ``tests.test_marketing_ladder_rounds`` (claims from 2025-01-01, ways
of telling from 2025-02-01, the scene from 2025-03-01, each for 7 days); the step-2 test is one kept ad from
2025-01-01. No paid call is made and nothing is sent to Meta.
"""
from datetime import date, datetime, time, timezone
from decimal import Decimal
from unittest.mock import patch

from sqlalchemy import inspect, text

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import ProductRecord
from app.library import service as library
from app.main import app
from app.marketing import ad_test_schedule, workflow
from app.marketing.conclusion_contracts import MarketingProductConclusion
from app.marketing.models import MarketingProjectRecord
from app.platform.http_identity import request_tenant_context
import tests.test_group_handoff_test_page as page_tests
from tests.test_marketing_adds_to_cart import SETTING
from tests.test_marketing_ladder_rounds import CLAIMS_AB
from tests.test_marketing_test_schedule import days

WINDOW = "7d_click_1d_view"


class ConclusionFixtures(page_tests.TestPageFixtures):
    def conclusion(self, product_id, test_id=None, expect=200) -> dict:
        response = self.client.get("/api/v1/marketing/conclusion",
                                   params={"product_id": product_id, **({"test_id": test_id} if test_id else {})})
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingProductConclusion.model_validate(response.json())
            self.assertNotIn("etag", response.headers)
        return response.json()

    def rows(self) -> dict:
        """How many rows every table holds."""
        with tenant_session(self.context) as session:
            connection = session.connection()
            return {name: connection.execute(text(f'SELECT count(*) FROM "{name}"')).scalar()
                    for name in inspect(connection).get_table_names()}

    def stored_groups(self, round_id) -> dict:
        """The groups of the round's latest evaluation as stored, by group id."""
        results = self.round_row(round_id)["evaluation"]["results"]
        return {r["id"].removeprefix("group:"): r for r in results if r["kind"] == "group"}

    def same_as_stored(self, view):
        """Each group's numbers on the page are the stored evaluation's own."""
        stored = self.stored_groups(view["id"])
        self.assertEqual(set(stored), {group["id"] for group in view["groups"]})
        counted = "purchases" if view["metric"] == "cpa" else "adds_to_cart"
        for group in view["groups"]:
            result = stored[group["id"]]
            self.assertEqual((group["label"], group["estimate"], group["interval_low"], group["interval_high"]),
                             (result["label"], result["estimate"], result["interval_low"], result["interval_high"]))
            self.assertEqual(Decimal(group["spend"]), Decimal(result["totals"]["spend"]))
            self.assertEqual(Decimal(group[counted]), Decimal(result["totals"][counted]))


class LadderConclusionTests(ConclusionFixtures):
    def test_every_number_is_the_latest_evaluation_s_and_reading_writes_nothing(self):
        test, _, row, original = self.passed_group()
        product = test["product_id"]
        before, revision = self.rows(), self.revision_of(test["id"])
        found = self.conclusion(product)
        self.assertEqual((self.rows(), self.revision_of(test["id"]), self.round_row(row["id"])["revision"]),
                         (before, revision, row["revision"]))

        self.assertEqual((found["product_id"], found["empty"], found["waiting"]), (product, None, None))
        self.assertEqual(found["tests"], [{"id": test["id"], "started_on": "2025-01-01", "rounds": 3,
                                           "execution_mode": "byok"}])
        shown, read = found["test"], self.ladder(test["id"])
        self.assertEqual({key: shown[key] for key in ("id", "ladder", "execution_mode", "currency", "target_cost",
                                                       "ended", "open_round")},
                         {"id": test["id"], "ladder": True, "execution_mode": "byok", "currency": "USD",
                          "target_cost": read["target_cost"], "ended": False, "open_round": None})
        # Newest first, and each round is what the test page reads of it.
        self.assertEqual([view["ordinal"] for view in shown["rounds"]], [3, 2, 1])
        self.assertEqual([(view["compares"], view["metric"], view["attribution_window"]) for view in shown["rounds"]],
                         [("elements", "cpa", WINDOW), ("expressions", "cost_per_add_to_cart", "1d_click"),
                          ("claims", "cost_per_add_to_cart", "1d_click")])
        for view, theirs in zip(shown["rounds"], reversed(read["rounds"])):
            self.assertEqual((view["status"], view["outdated"]), ("read", False))
            for key in ("id", "ordinal", "result_date", "result", "why_not_separated", "groups"):
                self.assertEqual(view[key], theirs[key], key)
            self.assertEqual((view["start_date"], view["end_date"]),
                             (theirs["effective_start_date"], theirs["effective_end_date"]))
            self.same_as_stored(view)
        # The sentence on top is the test page's standing: the group that met the cost per order.
        self.assertEqual(shown["summary"], {**read["standing"], "remaining": None})
        [passed] = shown["summary"]["groups"]
        self.assertEqual((shown["summary"]["kind"], passed["id"], passed["goal"], passed["ordinal"]),
                         ("passed_by_orders", original["id"], "meets_goal", 3))
        # It can be handed off; the test page is where that is confirmed.
        self.assertEqual(shown["handoffs"], [{
            "round_id": row["id"], "ordinal": 3, "group_id": original["id"], "label": passed["label"],
            "state": "can_hand_off", "handed": 0, "available": 2, "reason": None, "params": None,
            "decision_id": None}])
        # What the product's tests compared: the ways of telling, then the claims; the elements round adds none.
        by_round = {view["ordinal"]: view for view in shown["rounds"]}
        self.assertEqual(found["findings"], [
            {"kind": "expression" if ordinal == 2 else "claim", "label": group["label"],
             "metric": "cost_per_add_to_cart", "outcome": group["outcome"], "goal": None, "test_id": test["id"],
             "started_on": "2025-01-01", "round_id": by_round[ordinal]["id"], "ordinal": ordinal,
             "execution_mode": "byok"}
            for ordinal in (2, 1) for group in by_round[ordinal]["groups"]])
        self.assertEqual(sorted(f["outcome"] for f in found["findings"]), ["lost", "lost", "won", "won"])

    def test_a_group_that_passed_says_where_it_stands_with_localization(self):
        test, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)

        def handoff():
            [only] = self.conclusion(test["product_id"])["test"]["handoffs"]
            return only["state"], only["handed"], only["available"], only["reason"], only["decision_id"]

        self.assertEqual(handoff(), ("can_hand_off", 0, 2, None, None))
        confirmed = self.confirm(row, [first], form=self.FORM)
        before = self.rows()
        self.assertEqual(handoff(), ("handed_off", 1, 1, None, confirmed["decision_ids"][0]))
        # Rechecking the handoff that was written is a read too.
        self.assertEqual(self.rows(), before)
        # The offer is withdrawn: the page says it needs confirming again, with the test page's own reason.
        library.withdraw_version(self.owner, confirmed["offer_version_id"], reason="The bundle changed.")
        [(_, _, reason)] = self.existing(row)
        before = self.rows()
        self.assertEqual(handoff(), ("needs_reconfirm", 0, 2, reason, None))
        self.assertEqual((reason, self.rows()), ("handoff_commercial_version_unavailable", before))
        # Confirmed again, the image stands handed off and the earlier record no longer speaks for it.
        again = self.confirm(row, [first], form={"sku": "AC-HOME-01B", "quantity": 1})
        self.assertEqual(handoff(), ("handed_off", 1, 1, None, again["decision_ids"][0]))

    def test_one_image_of_a_group_can_need_confirming_again_while_another_stands(self):
        test, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        lapsed = self.confirm(row, [first], form=self.FORM)
        standing = self.confirm(row, [second], form={"sku": "AC-HOME-01B", "quantity": 1})
        library.withdraw_version(self.owner, lapsed["offer_version_id"], reason="The bundle changed.")
        [handoff] = self.conclusion(test["product_id"])["test"]["handoffs"]
        # The one that stands is still counted and still opens Localization.
        self.assertEqual((handoff["state"], handoff["handed"], handoff["available"], handoff["reason"],
                          handoff["decision_id"]),
                         ("needs_reconfirm", 1, 1, "handoff_commercial_version_unavailable",
                          standing["decision_ids"][0]))

    def test_a_handoff_that_no_longer_stands_is_said_after_its_group_stops_passing(self):
        test, _, row, original = self.passed_group()
        first, _ = self.group_images(row, original)
        [passing] = self.conclusion(test["product_id"])["test"]["handoffs"]
        self.confirm(row, [first], form=self.FORM)
        lapsed = {**passing, "state": "needs_reconfirm", "handed": 0, "available": 0,
                  "reason": "marketing_evidence_stale", "params": None, "decision_id": None}

        def said():
            before = self.rows()
            shown = self.conclusion(test["product_id"])["test"]
            self.assertEqual(self.rows(), before)
            latest = shown["rounds"][0]
            return latest["status"], latest["result"], shown["summary"]["kind"], shown["handoffs"]

        # A newer full report in which nobody sells, confirmed and not evaluated: the round's numbers are not
        # shown, and the handoff written on the earlier ones is said to need confirming again.
        played = self.round_row(row["id"])
        self.orders_report(test["id"], row["id"], days(date(2025, 3, 1), 7),
                           {binding["ad_id"]: "0" for binding in played["bindings"]})
        self.assertEqual(said(), ("ready", None, "leading", [lapsed]))
        # Read again on the test page, no group meets the goal any more. The handoff is still said: Localization
        # refuses it, so the page may not go quiet about it.
        self.evaluate(row["id"])
        self.assertEqual(said(), ("read", "none_passed", "leading", [lapsed]))
        [(_, current, reason)] = self.existing(row)
        self.assertEqual((current, reason), (False, lapsed["reason"]))

    def test_an_earlier_round_keeps_its_last_result_when_its_data_changes_afterwards(self):
        test, _, row, _ = self.passed_group()
        product = test["product_id"]
        before = {view["ordinal"]: view for view in self.conclusion(product)["test"]["rounds"]}
        # The test page reads only the latest round again. A report sent back for the first round after it
        # closed is not evaluated, so that round has nothing newer to show and nowhere to be read.
        first = self.round_row(before[1]["id"])
        _, confirmed = self.adds_report(test["id"], first["id"], days(date(2025, 1, 1), 7),
                                        {binding["ad_id"]: "9" for binding in first["bindings"]})
        self.assertEqual(confirmed, 200)
        self.assertFalse(self.round_row(first["id"])["evaluation"]["current"])
        with patch.object(workflow, "evaluate", wraps=workflow.evaluate) as evaluating:
            found = self.conclusion(product)
        self.assertEqual(evaluating.call_count, 0)
        after = {view["ordinal"]: view for view in found["test"]["rounds"]}
        self.assertEqual(after[1], {**before[1], "outdated": True})
        self.same_as_stored(after[1])
        self.assertEqual((after[2], after[3], found["test"]["open_round"]), (before[2], before[3], None))
        self.assertEqual(sorted(f["outcome"] for f in found["findings"] if f["ordinal"] == 1), ["lost", "won"])

    def test_the_latest_round_of_an_ended_test_can_still_be_read_on_the_test_page(self):
        test, _, row, _ = self.passed_group()
        self.end_ladder(test["id"])
        product = test["product_id"]
        shown = self.conclusion(product)["test"]
        self.assertEqual((shown["ended"], shown["open_round"], shown["rounds"][0]["status"], shown["summary"]["kind"]),
                         (True, None, "read", "passed_by_orders"))
        played = self.round_row(row["id"])
        self.orders_report(test["id"], row["id"], days(date(2025, 3, 1), 7),
                           {binding["ad_id"]: "0" for binding in played["bindings"]})
        shown = self.conclusion(product)["test"]
        latest = shown["rounds"][0]
        self.assertEqual((shown["ended"], latest["status"], latest["outdated"], latest["groups"]),
                         (True, "ready", False, []))
        self.assertEqual(shown["open_round"], {"ordinal": 3, "result_date": latest["result_date"], "status": "ready"})
        self.assertEqual((shown["summary"]["kind"], shown["handoffs"]), ("leading", []))

    def test_a_round_that_ended_without_a_result_says_so(self):
        test, _, row = self.elements_ladder("mock")
        self.end_ladder(test["id"])
        found = self.conclusion(test["product_id"])
        shown = found["test"]
        latest = shown["rounds"][0]
        self.assertEqual({key: latest[key] for key in ("id", "status", "outdated", "result", "groups")},
                         {"id": row["id"], "status": "no_result", "outdated": False, "result": None, "groups": []})
        self.assertEqual((shown["ended"], shown["open_round"], shown["summary"]["kind"],
                          [view["status"] for view in shown["rounds"]]),
                         (True, None, "leading", ["no_result", "read", "read"]))
        self.assertEqual({(f["ordinal"], f["execution_mode"]) for f in found["findings"]}, {(2, "mock"), (1, "mock")})

    def test_a_round_whose_latest_report_is_not_evaluated_shows_no_numbers(self):
        test, _, row, _ = self.passed_group()
        played = self.round_row(row["id"])
        self.orders_report(test["id"], row["id"], days(date(2025, 3, 1), 7),
                           {binding["ad_id"]: "5" for binding in played["bindings"]})
        before = self.rows()
        with patch.object(workflow, "evaluate", wraps=workflow.evaluate) as evaluating:
            found = self.conclusion(test["product_id"])
        self.assertEqual((evaluating.call_count, self.rows()), (0, before))
        shown = found["test"]
        latest = shown["rounds"][0]
        self.assertEqual({key: latest[key] for key in ("ordinal", "status", "result", "why_not_separated", "groups")},
                         {"ordinal": 3, "status": "ready", "result": None, "why_not_separated": None, "groups": []})
        self.assertEqual(shown["open_round"],
                         {"ordinal": 3, "result_date": latest["result_date"], "status": "ready"})
        # Nothing of that round is said: the test is back to the winner of its ways of telling, and nothing
        # is offered to Localization.
        self.assertEqual((shown["summary"]["kind"], shown["summary"]["groups"][0]["ordinal"], shown["handoffs"]),
                         ("leading", 2, []))
        # It is still a test that has a result.
        self.assertEqual([option["id"] for option in found["tests"]], [test["id"]])

    def test_a_winner_by_adds_to_cart_is_only_leading(self):
        test, _ = self.claims_round({"a1": "20"})
        found = self.conclusion(test["product_id"])
        shown = found["test"]
        [view] = shown["rounds"]
        self.same_as_stored(view)
        won = [group for group in view["groups"] if group["outcome"] == "won"]
        self.assertEqual(len(won), 1)
        self.assertEqual(shown["summary"], {
            "kind": "leading", "metric": "cost_per_add_to_cart", "remaining": None,
            "groups": [{**won[0], "round_id": view["id"], "ordinal": 1}]})
        self.assertEqual((shown["execution_mode"], shown["handoffs"], shown["ended"]), ("mock", [], False))
        self.assertEqual([(f["kind"], f["goal"], f["execution_mode"]) for f in found["findings"]],
                         [("claim", None, "mock")] * 2)
        self.assertEqual({f["outcome"] for f in found["findings"]}, {"won", "lost"})
        self.assertEqual([option["execution_mode"] for option in found["tests"]], ["mock"])

    def test_a_winner_by_click_rate_is_only_leading(self):
        test, _ = self.claims_round({"a1": "20"}, mode="byok", adds_to_cart_tracked=False)
        row = self.round_row(test["current_round_id"])
        self.assertEqual(row["snapshot"]["plan"]["rules"]["business_metric"], "ctr")
        # A newer report in which the ads of the first claim are clicked six times as often: it leads.
        lead = row["snapshot"]["plan"]["groups"][0]
        leading = {e["entry_id"] for e in row["handoff"]["entries"] if e["combination_id"] in lead["combination_ids"]}
        report = f"Day,Ad ID,Amount spent (USD),Impressions,Link clicks,Adds to cart,{SETTING}\n" + "".join(
            f"{day},{b['ad_id']},{10 + index},10000,{600 if b['entry_id'] in leading else 100},4,1-day click\n"
            for index, day in enumerate(days(date(2025, 1, 1), 7)) for b in row["bindings"])
        path = f"/api/v1/marketing/tests/{test['id']}/rounds/{row['id']}/report"
        preview = self.client.post(f"{path}/preview", headers=self.headers(row["revision"]), json={
            **self.csv(row, csv_text=report, attribution_window="1d_click"), "source_mode": "customer_file"})
        self.assertEqual((preview.status_code, preview.json()["issues"]), (201, []), preview.text)
        confirmed = self.client.post(f"{path}/confirm", headers=self.headers(int(preview.headers["etag"].strip('"'))),
                                     json={"batch_id": preview.json()["id"]})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.evaluate(row["id"])

        found = self.conclusion(test["product_id"])
        shown = found["test"]
        [view] = shown["rounds"]
        self.assertEqual((view["metric"], view["status"], view["result"]), ("ctr", "read", "winner"))
        [won] = [group for group in view["groups"] if group["outcome"] == "won"]
        self.assertEqual(won["id"], lead["id"])
        # Real delivery and a clear winner, and still nothing is called passed or offered to Localization.
        self.assertEqual(shown["summary"], {"kind": "leading", "metric": "ctr", "remaining": None,
                                            "groups": [{**won, "round_id": view["id"], "ordinal": 1}]})
        self.assertEqual((shown["execution_mode"], shown["handoffs"]), ("byok", []))
        self.assertEqual({(f["kind"], f["metric"], f["goal"]) for f in found["findings"]}, {("claim", "ctr", None)})
        self.assertEqual(sorted(f["outcome"] for f in found["findings"]), ["lost", "won"])

    def test_example_data_that_met_the_goal_cannot_be_handed_off(self):
        test, _, row = self.elements_ladder("mock")
        original = row["snapshot"]["plan"]["groups"][0]
        self.play(test["id"], lambda _, group: {"purchases": "5" if group == original["id"] else "0"})
        shown = self.conclusion(test["product_id"])["test"]
        self.assertEqual((shown["execution_mode"], shown["summary"]["kind"]), ("mock", "passed_by_orders"))
        [handoff] = shown["handoffs"]
        self.assertEqual((handoff["group_id"], handoff["state"], handoff["handed"], handoff["available"],
                          handoff["reason"], handoff["decision_id"]),
                         (original["id"], "cannot", 0, 0, "marketing_group_not_qualified", None))
        self.assertEqual(self.options(row["id"])["groups"], [])


class AnotherCountryConclusionTests(ConclusionFixtures):
    #: Localization takes only United States, English, US dollar ads as a source (contract §4.1).
    MARKET = "CA"

    def test_a_market_localization_does_not_take_is_said(self):
        test, _, _, original = self.passed_group()
        [handoff] = self.conclusion(test["product_id"])["test"]["handoffs"]
        self.assertEqual((handoff["group_id"], handoff["state"], handoff["available"], handoff["reason"]),
                         (original["id"], "cannot", 0, "handoff_source_market_not_accepted"))


class StepTwoConclusionTests(ConclusionFixtures):
    def test_a_step_two_test_is_judged_by_orders_in_every_round(self):
        test, row = self.step_two_round(WINDOW, "feed")
        found = self.conclusion(test["product_id"])
        shown = found["test"]
        self.assertEqual((shown["id"], shown["ladder"], shown["execution_mode"], shown["target_cost"]),
                         (test["id"], False, "byok", self.client.get(
                             f"/api/v1/marketing/tests/{test['id']}").json()["plan_summary"]["target_cost"]))
        [view] = shown["rounds"]
        self.assertEqual((view["id"], view["compares"], view["metric"], view["attribution_window"], view["status"],
                          view["result"]), (row["id"], "single", "cpa", WINDOW, "read", "passed"))
        self.same_as_stored(view)
        [group] = view["groups"]
        result = self.client.get(f"/api/v1/marketing/tests/{test['id']}/rounds/{row['id']}/result").json()
        [comparison] = result["comparisons"]
        self.assertEqual((group["goal"], group["purchases"], group["remaining"]),
                         (comparison["status"], comparison["purchases"], comparison["remaining_purchases"]))
        self.assertEqual(shown["summary"], {"kind": "passed_by_orders", "metric": "cpa", "remaining": None,
                                            "groups": [{**group, "round_id": row["id"], "ordinal": 1}]})
        [handoff] = shown["handoffs"]
        self.assertEqual((handoff["state"], handoff["available"], handoff["group_id"]), ("can_hand_off", 1, group["id"]))
        # One ad compares neither claims nor ways of telling.
        self.assertEqual(found["findings"], [])

    def test_too_few_orders_say_how_many_the_closest_group_still_needs(self):
        test, row = self.step_two_round(WINDOW, "feed")
        self.orders_only_report(test["id"], row["id"], days(date(2025, 1, 1), 7), WINDOW, purchases="1")
        self.evaluate(row["id"])
        shown = self.conclusion(test["product_id"])["test"]
        [view] = shown["rounds"]
        self.same_as_stored(view)
        [group] = view["groups"]
        self.assertEqual((view["status"], view["result"], group["goal"], group["purchases"]),
                         ("read", "none_passed", "not_clear", "7"))
        result = self.client.get(f"/api/v1/marketing/tests/{test['id']}/rounds/{row['id']}/result").json()
        self.assertGreater(group["remaining"], 0)
        self.assertEqual(shown["summary"], {"kind": "not_clear", "metric": "cpa", "groups": [],
                                            "remaining": result["comparisons"][0]["remaining_purchases"]})
        self.assertEqual(shown["handoffs"], [])


class NothingToShowTests(ConclusionFixtures):
    def cancel(self, test):
        row = self.round_row(test["current_round_id"])
        response = self.client.post(f"/api/v1/marketing/tests/{test['id']}/cancel", headers=self.headers(row["revision"]),
                                    json={"note": None, "round_id": row["id"]})
        self.assertEqual(response.status_code, 200, response.text)

    def test_each_reason_there_is_no_test_to_show(self):
        project = self.exportable("mock")
        product = project["product_id"]
        nothing = {"product_id": product, "tests": [], "test": None, "findings": []}
        self.assertEqual(self.conclusion(product), {**nothing, "empty": "no_tests", "waiting": None})

        self.pass_ads(project, *CLAIMS_AB)
        test = self.start_ladder(project, start_date="2025-01-01")
        waiting = {"test_id": test["id"], "ordinal": 1, "result_date": "2025-01-10", "package_made": False}
        early = datetime.combine(date(2025, 1, 9), time(12), tzinfo=timezone.utc)
        with patch.object(ad_test_schedule, "utcnow", return_value=early):
            self.assertEqual(self.conclusion(product),
                             {**nothing, "empty": "waiting", "waiting": {**waiting, "status": "waiting"}})
        # Past the day and no report sent back: the page says so instead of promising a date.
        self.assertEqual(self.conclusion(product),
                         {**nothing, "empty": "waiting", "waiting": {**waiting, "status": "report_missing"}})

        self.cancel(test)
        self.assertEqual(self.conclusion(product), {**nothing, "empty": "none_reported", "waiting": None})

    def test_a_report_not_yet_evaluated_can_be_read_on_the_test_page(self):
        test, _ = self.started()
        current = self.client.get(f"/api/v1/marketing/tests/{test['id']}").json()
        self.answer_checks(current)
        self.package_test(current)
        self.drain(job_types=("marketing.export",))
        row = self.round_row(current["current_round_id"])
        ads = {f"1{n:03d}": entry for n, entry in enumerate(row["handoff"]["entries"], 1)}
        bound = self.client.post(f"/api/v1/marketing/tests/{test['id']}/rounds/{row['id']}/bindings",
                                 headers=self.headers(row["revision"]), json={"ad_account_id": "act_123", "bindings": [
                                     {"ad_id": ad, "entry_id": entry["entry_id"]} for ad, entry in ads.items()]})
        self.assertEqual(bound.status_code, 200, bound.text)
        _, confirmed = self.adds_report(test["id"], row["id"], days(date(2025, 1, 1), 7), {ad: "4" for ad in ads})
        self.assertEqual(confirmed, 200)
        found = self.conclusion(test["product_id"])
        self.assertEqual((found["empty"], found["tests"], found["test"]), ("waiting", [], None))
        self.assertEqual(found["waiting"], {"test_id": test["id"], "ordinal": 1, "result_date": "2025-01-10",
                                            "status": "ready", "package_made": True})


class SwitchingTests(ConclusionFixtures):
    def test_the_newest_test_with_a_result_is_shown_and_another_can_be_asked_for(self):
        first, project = self.claims_round({"a1": "20"})
        product = first["product_id"]
        self.end_ladder(first["id"])
        second = self.start_ladder(self.read_ideas(project), start_date="2025-06-01")
        plan = self.round_row(second["current_round_id"])["snapshot"]["plan"]
        self.deliver(second["id"], {c["id"]: "20" for c in plan["combinations"] if c["angle_id"] == "a2"})

        found = self.conclusion(product)
        self.assertEqual(found["tests"], [
            {"id": second["id"], "started_on": "2025-06-01", "rounds": 1, "execution_mode": "mock"},
            {"id": first["id"], "started_on": "2025-01-01", "rounds": 1, "execution_mode": "mock"}])
        self.assertEqual((found["test"]["id"], found["test"]["ended"]), (second["id"], False))
        earlier = self.conclusion(product, first["id"])
        self.assertEqual((earlier["test"]["id"], earlier["test"]["ended"], earlier["test"]["summary"]["kind"]),
                         (first["id"], True, "leading"))
        # The list and what the product's tests compared do not depend on the test shown: newest first.
        self.assertEqual((earlier["tests"], earlier["findings"]), (found["tests"], found["findings"]))
        self.assertEqual([(f["test_id"], f["started_on"]) for f in found["findings"]],
                         [(second["id"], "2025-06-01")] * 2 + [(first["id"], "2025-01-01")] * 2)

        # An id nobody has and a test of another product are not found, in the same words.
        unknown = self.conclusion(product, "mp_missing", expect=404)
        self.assertEqual(unknown["code"], "marketing_test_not_found")
        with tenant_session(self.context) as session:
            session.add(ProductRecord(id="prod_acme_charge_travel", workspace_id=self.context.workspace_id,
                                      name="Acme Charge Travel"))
        self.assertEqual(self.conclusion("prod_acme_charge_travel")["empty"], "no_tests")
        self.assertEqual({**self.conclusion("prod_acme_charge_travel", first["id"], expect=404), "trace_id": None},
                         {**unknown, "trace_id": None})

    def test_a_test_without_a_result_cannot_be_asked_for(self):
        first, project = self.claims_round({"a1": "20"})
        self.end_ladder(first["id"])
        second = self.start_ladder(self.read_ideas(project), start_date="2025-06-01")
        found = self.conclusion(first["product_id"])
        # The one still running has no result: the earlier one is shown and listed alone.
        self.assertEqual(([option["id"] for option in found["tests"]], found["test"]["id"], found["empty"]),
                         ([first["id"]], first["id"], None))
        self.assertEqual(self.conclusion(first["product_id"], second["id"], expect=404)["code"],
                         "marketing_test_not_found")

    def test_a_test_made_the_earlier_way_never_appears(self):
        test, _ = self.step_two_round(WINDOW, "feed")
        product = test["product_id"]
        self.assertEqual(self.conclusion(product)["test"]["id"], test["id"])
        # The same product, rounds and result: only how the test was made differs.
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, test["id"]).flow = "plan_first"
        found = self.conclusion(product)
        self.assertEqual((found["empty"], found["tests"], found["test"], found["findings"]), ("no_tests", [], None, []))
        self.conclusion(product, test["id"], expect=404)


class ConclusionAccessTests(ConclusionFixtures):
    def setUp(self):
        super().setUp()
        self.test, _ = self.claims_round({"a1": "20"})
        self.product = self.test["product_id"]

    def test_owner_and_member_both_read_it(self):
        for reader in (self.owner, self.member):
            self.use(reader)
            self.assertEqual(self.conclusion(self.product)["test"]["id"], self.test["id"])

    def test_another_workspace_reads_the_product_as_missing(self):
        owner, other = self.context, self._make_context()
        before = self.rows()
        self.use(other)
        try:
            refused = self.conclusion(self.product, expect=404)
            self.assertEqual(refused["code"], "product_not_found")
            for asked in (self.conclusion(self.product, self.test["id"], expect=404),
                          self.conclusion("prod_missing", expect=404)):
                self.assertEqual({**asked, "trace_id": None}, {**refused, "trace_id": None})
            # With a product of its own, this Workspace's test is an id nobody has.
            with tenant_session(other) as session:
                session.add(ProductRecord(id="prod_northpeak_dock", workspace_id=other.workspace_id,
                                          name="Northpeak Dock"))
            self.assertEqual(self.conclusion("prod_northpeak_dock")["empty"], "no_tests")
            unknown = self.conclusion("prod_northpeak_dock", "mp_missing", expect=404)
            self.assertEqual(unknown["code"], "marketing_test_not_found")
            self.assertEqual({**self.conclusion("prod_northpeak_dock", self.test["id"], expect=404), "trace_id": None},
                             {**unknown, "trace_id": None})
        finally:
            self.use(owner)
        after = self.rows()
        self.assertEqual({**after, "products": after["products"] - 1}, before)

    def test_a_request_without_a_verified_member_is_refused(self):
        app.dependency_overrides.pop(request_tenant_context)
        try:
            with patch.object(config, "LOCAL_IDENTITY_ENABLED", False):
                refused = self.conclusion(self.product, expect=401)
        finally:
            app.dependency_overrides[request_tenant_context] = lambda: self.context
        self.assertEqual(refused["code"], "delegated_identity_required")
