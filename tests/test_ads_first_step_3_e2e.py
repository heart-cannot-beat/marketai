"""Ads-first step 3 from one end to the other (design 2026-12-23 §8, #422).

A test finds a group of ads that sells; the Owner hands the group to Localization on the test page, with the
short form; Localization takes each ad as a source; the product's Results view says the group is handed off.
The same test on example data reaches the same result and hands off nothing, anywhere.

The offer the short form publishes sells in the test's market only (design §5.5), and the creative library
takes a fact of another market only for an offer that sells there (#54). So a batch to another market needs
that market on the offer first: a new version of the offer, which the ads are then confirmed with again. The
second test goes that way to a running batch.

Each step is the request its page sends, one after another on the same Workspace: the test page
(``get_marketing_evidence_handoff``, ``confirm_marketing_group_handoff``), Localization
(``/api/v1/localization/workspace`` and a batch) and the Results view (``get_marketing_product_conclusion``).
What each rule refuses on its own is in the tests of #418-#421; this file is the way through.

The ladders are the Acme Charge Home ones of ``tests.test_marketing_group_handoff``: three rounds, the last from
2025-03-01 for 7 days and judged by orders. No paid call is made and nothing is sent to Meta.
"""
from types import SimpleNamespace

from app.adapters.persistence.database import tenant_session
from app.library import service as library
from app.scale.candidates import list_eligible_candidates
from tests.support.offers import republish_offer
import tests.test_group_handoff_downstream as downstream_tests
import tests.test_marketing_product_conclusion as conclusion_tests


# Where a paid job, a reserved or spent amount, a use of a Key or a launch would leave a row.
PAID_OR_SENT = {"jobs", "operation_records", "launch_operations", "spend_reservations", "capacity_reservations",
                "cost_ledger", "provider_cost_ledger", "usage_events"}


class StepThreeFixtures(conclusion_tests.ConclusionFixtures):
    def sources(self) -> dict:
        """The ads Localization's page offers as sources, by the image."""
        response = self.client.get("/api/v1/localization/workspace")
        self.assertEqual(response.status_code, 200, response.text)
        return {source["asset_version_id"]: source for source in response.json()["eligible_sources"]}

    def results(self, test) -> tuple[dict, dict]:
        """The Results view of the test's product: the test it shows, and the one group it speaks of."""
        shown = self.conclusion(test["product_id"])["test"]
        self.assertEqual(shown["id"], test["id"])
        [handoff] = shown["handoffs"]
        return shown, handoff

    def paid_or_sent(self) -> dict:
        """How many rows the tables of jobs, spend and calls to Meta hold."""
        return {name: count for name, count in self.rows().items()
                if name in PAID_OR_SENT or name.startswith("meta_call_")}

    def scale_candidates(self) -> list[str]:
        with tenant_session(self.context) as session:
            return [item.decision_id for item in list_eligible_candidates(session, self.context)]

    def handed(self, test, image, offer_version_id) -> SimpleNamespace:
        """One ad as Localization offers it, with the offer it was handed off with."""
        offer = self.offer_version(offer_version_id)
        return SimpleNamespace(image=image, decision=self.sources()[image]["decision_id"], offer_entry=offer.entry_id,
                               offer_version=offer.id, product_version=self.product(test)[1])

    def run_batch(self, handed, batch):
        """Prepare the batch with the market's facts and confirm it: it runs."""
        self.assertIn(self.prepare(handed, batch)["truth_status"], ("full", "degraded"))
        running = downstream_tests.LocalizationBatches.confirm(self, handed, batch)
        self.assertEqual(running.status_code, 200, running.text)
        self.assertEqual((len(running.json()["item_ids"]), self.batch_page(batch)["phase"]), (1, "running"))


class StepThreeEndToEndTests(StepThreeFixtures):
    def test_a_group_that_sells_goes_from_the_test_page_to_localization_and_the_results_view_says_so(self):
        # A test of three rounds. In the last one, judged by orders on real delivery, the original group met the
        # cost per order: its two ads sold 28 between them.
        test, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        _, product_version = self.product(test)
        shown, group = self.results(test)
        self.assertEqual((shown["execution_mode"], shown["summary"]["kind"]), ("byok", "passed_by_orders"))
        self.assertEqual([(g["id"], g["goal"]) for g in shown["summary"]["groups"]], [(original["id"], "meets_goal")])
        # The Results view says it can be handed off, and Localization has nothing of it yet.
        self.assertEqual((group["group_id"], group["state"], group["handed"], group["available"]),
                         (original["id"], "can_hand_off", 0, 2))
        self.assertEqual(self.sources(), {})
        before = self.paid_or_sent()
        self.assertTrue(PAID_OR_SENT <= set(before), sorted(PAID_OR_SENT - set(before)))

        # The test page: the group and its two ads, no offer that fits, and the short form for an Owner.
        found = self.options(row["id"])
        self.assertEqual([[a["asset_version_id"] for a in g["assets"]] for g in found["groups"]], [[first, second]])
        self.assertEqual((found["offers"], found["can_publish_offer"], found["source_accepted"]), ([], True, True))
        # One confirmation publishes the offer and hands off both ads.
        confirmed = self.confirm(row, [first, second], form=self.FORM)
        self.assertTrue(confirmed["offer_published"])
        self.assertEqual((len(confirmed["decision_ids"]), confirmed["no_meta_writes"]), (2, True))
        self.assertEqual(sorted(self.existing(row)), sorted([(first, True, None), (second, True, None)]))

        # Localization offers both ads as sources, on the test's product version and the offer just published.
        sources = self.sources()
        self.assertEqual(set(sources), {first, second})
        self.assertEqual({source["decision_id"] for source in sources.values()}, set(confirmed["decision_ids"]))
        for source in sources.values():
            self.assertEqual((source["product_version_id"], source["offer_version_id"], source["source_market"]),
                             (product_version, confirmed["offer_version_id"], "US"))
        # The Results view says the group is handed off, both ads; a Member reads the same.
        for reader in (self.owner, self.member):
            self.use(reader)
            shown, group = self.results(test)
            self.assertEqual(shown["summary"]["kind"], "passed_by_orders")
            self.assertEqual((group["state"], group["handed"], group["available"], group["reason"]),
                             ("handed_off", 2, 0, None))
            self.assertIn(group["decision_id"], confirmed["decision_ids"])
        # It is an ad for Localization only: no combination to reuse, and nothing for Scale.
        self.assertEqual(self.round_row(row["id"])["evaluation"]["confirmed_combinations"], [])
        self.assertEqual(self.scale_candidates(), [])
        # None of it started a paid job, reserved or spent anything, or called Meta.
        self.assertEqual(self.paid_or_sent(), before)

    def test_a_batch_to_another_market_needs_that_market_on_the_offer_and_the_ads_confirmed_again(self):
        test, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        confirmed = self.confirm(row, [first, second], form=self.FORM)
        offer = self.offer_version(confirmed["offer_version_id"])
        self.assertEqual(offer.content["market_scope"], ["US"])
        handed = self.handed(test, first, offer.id)

        # Localization takes a batch on the ad to another market. Its facts there cannot be published: the
        # offer does not sell in that market, and the creative library says so.
        batch = self.draft(handed)
        self.assertNotEqual(batch["country"], "US")
        with self.assertRaises(library.LibraryValidationError) as refusal:
            self.truth_sources(handed, batch["country"])
        self.assertEqual({finding["code"] for finding in refusal.exception.report["blocking"]}, {"fact_offer_market_scope"})

        # The Owner adds the market to the offer in the creative library: a new version. The handoff made with
        # the earlier one no longer stands, and every page says the same.
        wider = republish_offer(self.owner, offer.entry_id, {**offer.content, "market_scope": ["US", batch["country"]]})
        self.assertEqual(self.library_version(offer.id), ("superseded", "eligible"))
        _, group = self.results(test)
        reason = "handoff_commercial_version_unavailable"
        self.assertEqual((group["state"], group["handed"], group["available"], group["reason"]),
                         ("needs_reconfirm", 0, 2, reason))
        self.assertEqual(sorted(self.existing(row)), sorted([(first, False, reason), (second, False, reason)]))
        self.assertEqual(self.sources(), {})

        # The wider offer fits, so no form is needed and a Member may confirm the two ads again.
        self.assertEqual([found["id"] for found in self.options(row["id"])["offers"]], [wider])
        self.use(self.member)
        again = self.confirm(row, [first, second], offer=wider)
        self.use(self.owner)
        self.assertFalse(again["offer_published"])
        self.assertTrue(set(again["decision_ids"]).isdisjoint(confirmed["decision_ids"]))
        _, group = self.results(test)
        self.assertEqual((group["state"], group["handed"], group["available"]), ("handed_off", 2, 0))
        # A batch on the ad to that market is prepared with the market's facts and confirmed: it runs.
        handed = self.handed(test, first, wider)
        self.assertIn(handed.decision, again["decision_ids"])
        self.run_batch(handed, self.draft(handed, target=batch["target"]))

    def test_the_same_test_on_example_data_hands_off_nothing_anywhere(self):
        test, _, row = self.elements_ladder("mock")
        original = row["snapshot"]["plan"]["groups"][0]
        row = self.play(test["id"], lambda _, group: {"purchases": "5" if group == original["id"] else "0"})
        image = self.group_images(row, original)[0]

        def nothing_handed_off():
            shown, group = self.results(test)
            self.assertEqual((shown["execution_mode"], shown["summary"]["kind"]), ("mock", "passed_by_orders"))
            self.assertEqual((group["group_id"], group["state"], group["handed"], group["available"], group["reason"]),
                             (original["id"], "cannot", 0, 0, "marketing_group_not_qualified"))
            found = self.options(row["id"])
            self.assertEqual((found["groups"], found["assets"], found["existing"]), ([], [], []))
            self.assertEqual((self.sources(), self.scale_candidates()), ({}, []))

        # The group met the cost per order on example data: the Results view says so, and that it cannot be
        # handed off; the test page offers no ad to hand off.
        nothing_handed_off()
        # Asked for anyway, with the short form: refused, and no offer is published.
        self.refused_to_confirm(row, [image], "marketing_group_not_qualified", form=self.FORM)
        # Nor with an offer that fits, published in the creative library.
        _, offer = self.offer(row, self.product(test)[1])
        self.refused_to_confirm(row, [image], "marketing_group_not_qualified", offer=offer)
        nothing_handed_off()
