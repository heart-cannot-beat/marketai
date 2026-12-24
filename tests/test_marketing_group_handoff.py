"""Handing off the ads of a group that passed by orders in a test project's round (#418, ADR 0021).

A round of a test project (``flow = "ads_test"``) is judged group by group: a group that met the cost per order
on real delivery lets each of its images be handed to Localization, written as the same closed records a
plan-first handoff writes (ADR 0012), with the group named as the basis. A plan-first round keeps reading each
single ad (``tests.test_marketing_evidence_handoff``).

The ladders here are the real (BYOK) ones of ``tests.test_marketing_ladder_rounds``: Acme Charge Home ads, an
elements round from 2025-03-01 for 7 days in which the original (c1_1) runs against versions of its scene. With
``shared`` the original has two images. No paid call is made and nothing is sent to Meta.
"""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import func, select

from app import config
from app.adapters.persistence import models as m
from app.adapters.persistence.database import platform_session, tenant_session
from app.experiments.winner_eligibility import evaluate_winner_identity
from app.main import app
from app.marketing import ideas
from app.marketing.evidence_handoff import check_projection, current_evidence, scale_block_reason
from app.marketing.handoff_contracts import CreatedEvidenceHandoffEnvelope, EvidenceHandoffEnvelope
from app.marketing.models import MarketingProjectRecord
from app.marketing.service import MarketingError, digest
from app.marketing.workflow_models import MarketingRoundRecord
from app.platform.http_identity import request_tenant_context
from app.platform.runtime_role import WORKER_ROLE, entered_as
from app.scale.candidates import list_eligible_candidates
from tests.test_marketing_adds_to_cart import SETTING
from tests.test_marketing_ladder_rounds import NextRoundFixtures
from tests.test_marketing_test_schedule import days

#: A placement the user wrote, longer than the 40 characters the records took before #418.
LONG_PLACEMENT = "Facebook Feed, Instagram Feed, Instagram Stories and Reels only (no Audience Network)"


class GroupHandoffFixtures(NextRoundFixtures):
    #: The market and ad language the tests' ads are made for; a subclass may run somewhere else.
    MARKET, AD_LANGUAGE = "US", "en-US"

    def setUp(self):
        super().setUp()
        # The start form sends a two-letter market, the only kind an offer may cover and the records hold; the
        # fixtures these tests build on write the country's name, which the API still takes.
        create = ideas.create_ideas_project
        started = patch.object(ideas, "create_ideas_project", lambda session, ctx, **given: create(
            session, ctx, **{**given, "market": self.MARKET, "ad_language": self.AD_LANGUAGE}))
        started.start()
        self.addCleanup(started.stop)

    def passed_group(self, *, shared=True, orders="2"):
        """A real elements round whose original group passed by orders: each of its Meta ads sells ``orders`` a
        day (2 a day is 14 in the week: too few for an ad's own verdict, enough for two ads together) and the
        version beside it sells nothing. The test, the ideas, the round as evaluated and the original group."""
        test, project, row = self.elements_ladder("byok", shared=shared)
        original = row["snapshot"]["plan"]["groups"][0]
        row = self.play(test["id"], lambda _, group: {"purchases": orders if group == original["id"] else "0"})
        return test, project, row, original

    def group_images(self, row, group) -> list[str]:
        return [e["asset_version_id"] for e in row["handoff"]["entries"] if e["combination_id"] in group["combination_ids"]]

    def commercial_versions(self, row, **source):
        """The version in force of the test's product in the creative library, and an offer on it for the round's
        landing page, market, placement and currency. A test project's round is handed off with an offer of its
        own product's entry (#419). A Workspace that does not have the round gets a product of the same name."""
        plan = row["snapshot"]["plan"]
        with tenant_session(self.context) as s:
            def published(kind, content):
                entry = m.LibraryEntryRecord(id=m.new_id("lib"), workspace_id=self.context.workspace_id, entry_type=kind,
                                             display_name=kind, lifecycle="active")
                s.add(entry)
                s.flush()
                version = m.LibraryVersionRecord(id=m.new_id("libver"), workspace_id=self.context.workspace_id,
                    entry_id=entry.id, entry_type=kind, version_no=1, state="effective", eligibility="eligible",
                    content_json=content, content_hash=digest(content), published_by=self.context.initiator_id)
                s.add(version)
                s.flush()
                entry.current_version_id = version.id
                return version.id

            product = s.scalar(select(m.LibraryEntryRecord.current_version_id)
                .join(m.ProductRecord, m.ProductRecord.product_profile_entry_id == m.LibraryEntryRecord.id)
                .join(MarketingProjectRecord, MarketingProjectRecord.product_id == m.ProductRecord.id)
                .join(MarketingRoundRecord, MarketingRoundRecord.project_id == MarketingProjectRecord.id)
                .where(MarketingRoundRecord.workspace_id == self.context.workspace_id, MarketingRoundRecord.id == row["id"]))
            product = product or published("product", {"name": row["snapshot"]["understanding"]["product_name"]})
            offer = published("offer", {
                "name": "Acme Charge Home, one unit", "product_version_id": product,
                "item": {"sku": "AC-HOME-01", "quantity": 1}, "landing_page_url": plan["landing_page"],
                "market_scope": [plan["market"]], "valid_from": "2024-01-01",
                "source_market_snapshot": {"market": plan["market"], "placement": plan["placement"], "country": "US",
                                           "locale": "en-US", "currency": plan["currency"], **source}})
        return [product, offer]

    def options(self, round_id, expect=200):
        response = self.client.get(f"/api/v1/marketing/rounds/{round_id}/evidence-handoff")
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            EvidenceHandoffEnvelope.model_validate(response.json())
            return response.json()["data"]
        return response.json()

    def handoff(self, round_id, asset_version_id, offer_id, expect=201, evaluation_id=None, **changes):
        row = self.round_row(round_id)
        body = {"evaluation_id": evaluation_id or row["evaluation"]["id"], "asset_version_id": asset_version_id,
                "offer_version_id": offer_id, "confirms_tested_context": True, **changes}
        response = self.client.post(f"/api/v1/marketing/rounds/{round_id}/evidence-handoff",
                                    headers=self.headers(row["revision"]), json=body)
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 201:
            CreatedEvidenceHandoffEnvelope.model_validate(response.json())
            return response.json()["id"]
        return response.json()

    def refused(self, round_id, asset_version_id, offer_id, code, status=409, **changes):
        before = self.written()
        refusal = self.handoff(round_id, asset_version_id, offer_id, expect=status, **changes)
        self.assertEqual(refusal["code"], code, refusal)
        self.assertEqual(self.written(), before)
        return refusal

    def written(self) -> tuple:
        """How many of each record a handoff writes this Workspace has."""
        with tenant_session(self.context) as session:
            return tuple(session.scalar(select(func.count()).select_from(record).where(
                record.workspace_id == self.context.workspace_id)) for record in (
                    m.ExperimentRecord, m.ExperimentVersionRecord, m.ExperimentVersionCandidateRecord, m.JudgementRecord,
                    m.DecisionProposalRecord, m.DecisionConfirmationRecord, m.ExperimentDecisionRecord,
                    m.ContextualVerdictProjectionRecord))

    def records(self, decision_id):
        """The decision of a handoff with its frozen version, proof, confirmation and projection."""
        with tenant_session(self.context) as session:
            decision = session.get(m.ExperimentDecisionRecord, decision_id)
            version = session.get(m.ExperimentVersionRecord, decision.experiment_version_id)
            confirmation = session.get(m.DecisionConfirmationRecord, decision.confirmation_id)
            projection = session.scalar(select(m.ContextualVerdictProjectionRecord).where(
                m.ContextualVerdictProjectionRecord.decision_id == decision_id))
            judgement = session.get(m.JudgementRecord, decision.judgement_id)
            for record in (decision, version, confirmation, projection, judgement):
                session.expunge(record)
            return decision, version, version.frozen_snapshot_json["marketing_evidence_handoff"], confirmation, projection, judgement

    def recheck(self, decision_id, **kwargs):
        """What every downstream admission asks: None when the handoff still stands, else the refusal's code."""
        with tenant_session(self.context) as session:
            decision = session.get(m.ExperimentDecisionRecord, decision_id)
            version = session.get(m.ExperimentVersionRecord, decision.experiment_version_id)
            candidate = session.get(m.ExperimentVersionCandidateRecord, decision.experiment_version_candidate_id)
            try:
                check_projection(session, self.context, version, candidate, **kwargs)
            except MarketingError as refusal:
                return refusal.code
            return None

    def findings(self, decision_id) -> list[str]:
        with tenant_session(self.context) as session:
            return [f.code for f in evaluate_winner_identity(session, self.context, decision_id=decision_id)[1]]

    def group_result(self, row, group) -> dict:
        return next(r for r in row["evaluation"]["results"] if r["id"] == "group:" + group["id"])

    def orders_only_report(self, test_id, round_id, report_days, window, purchases="2"):
        """A confirmed report of a step-2 round under attribution ``window``: every Meta ad sells ``purchases`` a day."""
        row = self.round_row(round_id)
        text = "date,ad_id,spend,impressions,clicks,purchases,purchase_value\n" + "".join(
            f"{day},{b['ad_id']},{10 + index},10000,100,{purchases},300\n"
            for index, day in enumerate(report_days) for b in row["bindings"])
        path = f"/api/v1/marketing/tests/{test_id}/rounds/{round_id}/report"
        preview = self.client.post(f"{path}/preview", headers=self.headers(row["revision"]),
                                   json={**self.csv(row, csv_text=text, attribution_window=window), "source_mode": "customer_file"})
        self.assertEqual(preview.status_code, 201, preview.text)
        self.assertEqual(preview.json()["issues"], [])
        confirmed = self.client.post(f"{path}/confirm", headers=self.headers(int(preview.headers["etag"].strip('"'))),
                                     json={"batch_id": preview.json()["id"]})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)

    def step_two_round(self, window, placement):
        """A real step-2 test of one kept ad (c1_1) under ``window`` and ``placement``, 2025-01-01 for 7 days,
        delivered (20 orders a day) and evaluated. The test and its round."""
        project = self.exportable("byok")
        self.keep(project, "c1_1")
        with self.today(date(2024, 12, 20), "byok"):
            test = self.start_test(project, attribution_window=window, placement=placement, start_date="2025-01-01")
        self.answer_checks(test)
        self.package_test(test)
        self.drain(job_types=("marketing.export",))
        row = self.round_row(test["current_round_id"])
        entries = {f"7{n:03d}": entry for n, entry in enumerate(row["handoff"]["entries"], 1)}
        bound = self.client.post(f"/api/v1/marketing/tests/{test['id']}/rounds/{row['id']}/bindings",
                                 headers=self.headers(row["revision"]), json={"ad_account_id": "act_123", "bindings": [
                                     {"ad_id": ad, "entry_id": e["entry_id"]} for ad, e in entries.items()]})
        self.assertEqual(bound.status_code, 200, bound.text)
        self.orders_only_report(test["id"], row["id"], days(date(2025, 1, 1), 7), window, purchases="20")
        self.evaluate(row["id"])
        return test, self.round_row(row["id"])


class GroupHandoffTests(GroupHandoffFixtures):
    def test_each_image_of_a_group_that_passed_by_orders_is_handed_off_with_the_group_as_its_basis(self):
        test, _, row, original = self.passed_group()
        first, second = images = self.group_images(row, original)
        result = self.group_result(row, original)
        own = {r["id"]: r["business_status"] for r in row["evaluation"]["results"] if r["kind"] == "asset"}
        # Neither image has the orders for a verdict of its own; the two together passed.
        self.assertEqual((row["evaluation"]["qualified_asset_version_ids"], result["business_status"]), ([], "passes"))
        self.assertEqual({own[f"asset:{image}"] for image in images}, {"insufficient"})
        _, offer = self.commercial_versions(row)

        found = self.options(row["id"])
        self.assertEqual([(a["asset_version_id"], a["group_id"], a["localization"], a["scale"], a["scope"]) for a in found["assets"]],
                         [(image, original["id"], True, False, "exact_asset_only") for image in images])
        [group] = found["groups"]
        self.assertEqual((group["id"], group["name"]), (original["id"], original["name"]))
        self.assertEqual([(a["asset_version_id"], a["available"], a["reason"]) for a in group["assets"]],
                         [(image, True, None) for image in images])
        self.assertEqual(([o["id"] for o in found["offers"]], found["existing"]), ([offer], []))

        before = self.written()
        decision_id = self.handoff(row["id"], first, offer)
        once = self.written()
        self.assertEqual(once, tuple(count + 1 for count in before))
        # The same image, evaluation and offer confirmed again is the same record.
        self.assertEqual(self.handoff(row["id"], first, offer), decision_id)
        self.assertEqual(self.written(), once)
        other = self.handoff(row["id"], second, offer)
        self.assertNotEqual(other, decision_id)

        decision, version, proof, confirmation, projection, judgement = self.records(decision_id)
        self.assertEqual((proof["basis"], proof["scope"], proof["asset_version_id"], proof["relative_win_claimed"]),
                         ("group", "exact_asset_only", first, False))
        self.assertEqual(proof["group"], {"id": original["id"], "name": original["name"], "asset_version_ids": images})
        self.assertEqual((proof["round_id"], proof["evaluation_id"], proof["project_id"]),
                         (row["id"], row["evaluation"]["id"], test["id"]))
        # The system writes why: which test, which round, which group.
        for part in (test["id"], str(row["ordinal"]), original["name"]):
            self.assertIn(part, proof["note"])
        self.assertEqual(confirmation.authorization_evidence_json["note"], proof["note"])
        # The decision's numbers are the group's, not the image's own.
        self.assertEqual((str(decision.estimate), str(decision.interval_low), str(decision.interval_high), decision.metric),
                         (result["estimate"], result["interval_low"], result["interval_high"], "cpa"))
        self.assertEqual(decision.reason_codes_json,
                         ["marketing-handoff-v1", "business_target_passes", "group_passed_by_orders", "exact_asset_only"])
        self.assertEqual((judgement.result_json["basis"], judgement.result_json["group_id"]), ("group", original["id"]))
        self.assertEqual((confirmation.actor_id, confirmation.role, decision.actor_id),
                         (self.context.initiator_id, self.context.role, self.context.initiator_id))
        plan = row["snapshot"]["plan"]
        self.assertEqual((version.attribution_click_window_days, version.attribution_view_window_days), (7, 1))
        self.assertEqual((version.placement, projection.placement, version.budget_currency),
                         (plan["placement"], plan["placement"], plan["currency"]))
        self.assertEqual((plan["market"], version.market, projection.market), ("US", "US", "US"))
        self.assertEqual((projection.asset_version_id, projection.verdict), (first, "win"))
        self.assertEqual(self.events(row["id"])[-1], "marketing.evidence_handed_off")

        # Every admission asks again, and the handoff still stands.
        self.assertIsNone(self.recheck(decision_id))
        self.assertEqual(self.findings(decision_id), [])
        listed = self.options(row["id"])["existing"]
        self.assertEqual([(e["decision_id"], e["asset_version_id"], e["current"], e["reason"], e["scope"]) for e in listed],
                         [(decision_id, first, True, None, "exact_asset_only"), (other, second, True, None, "exact_asset_only")])

    def test_an_image_judged_on_its_own_as_not_passing_is_left_out_of_its_passing_group(self):
        # The first image sells 6 a day for little; the second has the orders for a verdict of its own (3 a day)
        # and spends 15 times as much: it misses the cost per order while the two together still meet it.
        test, project, row = self.elements_ladder("byok", shared=True)
        original = row["snapshot"]["plan"]["groups"][0]
        first, second = self.pictures(project, "c1_1")
        daily = {first: {"purchases": "6"}, second: {"purchases": "3", "spend_times": 15}}
        row = self.play(test["id"], lambda entry, _: daily.get(entry["asset_version_id"], {"purchases": "0"}))
        own = {r["id"]: r["business_status"] for r in row["evaluation"]["results"]}
        self.assertEqual((own[f"group:{original['id']}"], own[f"asset:{first}"], own[f"asset:{second}"]),
                         ("passes", "passes", "does_not_pass"))
        _, offer = self.commercial_versions(row)

        found = self.options(row["id"])
        self.assertEqual([a["asset_version_id"] for a in found["assets"]], [first])
        self.assertEqual({a["asset_version_id"]: (a["available"], a["reason"]) for a in found["groups"][0]["assets"]},
                         {first: (True, None), second: (False, "marketing_asset_failed_in_group")})
        self.refused(row["id"], second, offer, "marketing_asset_failed_in_group")
        self.handoff(row["id"], first, offer)

    def test_a_round_judged_by_adds_to_cart_hands_off_nothing(self):
        test, _ = self.claims_round({"a1": "20"}, mode="byok")
        row = self.round_row(test["current_round_id"])
        self.assertEqual((row["snapshot"]["plan"]["rules"]["business_metric"], self.ladder(test["id"])["rounds"][0]["result"]),
                         ("cost_per_add_to_cart", "winner"))
        _, offer = self.commercial_versions(row)
        found = self.options(row["id"])
        self.assertEqual((found["assets"], found["groups"], found["offers"]), ([], [], []))
        for entry in row["handoff"]["entries"]:
            self.refused(row["id"], entry["asset_version_id"], offer, "marketing_group_not_qualified")

    def test_a_round_judged_by_click_rate_hands_off_nothing(self):
        test, _ = self.claims_round({"a1": "20"}, mode="byok", adds_to_cart_tracked=False)
        row = self.round_row(test["current_round_id"])
        self.assertEqual(row["snapshot"]["plan"]["rules"]["business_metric"], "ctr")
        # A newer report in which the ads of the first claim are clicked six times as often: it leads.
        lead = row["snapshot"]["plan"]["groups"][0]
        leading = {e["entry_id"] for e in row["handoff"]["entries"] if e["combination_id"] in lead["combination_ids"]}
        text = f"Day,Ad ID,Amount spent (USD),Impressions,Link clicks,Adds to cart,{SETTING}\n" + "".join(
            f"{day},{b['ad_id']},{10 + index},10000,{600 if b['entry_id'] in leading else 100},4,1-day click\n"
            for index, day in enumerate(days(date(2025, 1, 1), 7)) for b in row["bindings"])
        path = f"/api/v1/marketing/tests/{test['id']}/rounds/{row['id']}/report"
        preview = self.client.post(f"{path}/preview", headers=self.headers(row["revision"]),
                                   json={**self.csv(row, csv_text=text, attribution_window="1d_click"), "source_mode": "customer_file"})
        self.assertEqual((preview.status_code, preview.json()["issues"]), (201, []), preview.text)
        confirmed = self.client.post(f"{path}/confirm", headers=self.headers(int(preview.headers["etag"].strip('"'))),
                                     json={"batch_id": preview.json()["id"]})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.evaluate(row["id"])
        row = self.round_row(row["id"])
        self.assertEqual((self.group_result(row, lead)["business_status"], self.ladder(test["id"])["rounds"][0]["result"],
                          row["evaluation"]["mature"], row["evaluation"]["current"]), ("passes", "winner", True, True))
        _, offer = self.commercial_versions(row)
        found = self.options(row["id"])
        self.assertEqual((found["assets"], found["groups"], found["offers"]), ([], [], []))
        for entry in row["handoff"]["entries"]:
            self.refused(row["id"], entry["asset_version_id"], offer, "marketing_group_not_qualified")

    def test_example_data_never_hands_off(self):
        test, _, row = self.elements_ladder()
        original = row["snapshot"]["plan"]["groups"][0]
        row = self.round_result(test["id"], {original["id"]: {"purchases": "5"}})
        self.assertEqual((row["execution_mode"], self.group_result(row, original)["business_status"]), ("mock", "passes"))
        _, offer = self.commercial_versions(row)
        found = self.options(row["id"])
        self.assertEqual((found["assets"], found["groups"]), ([], []))
        self.refused(row["id"], self.group_images(row, original)[0], offer, "marketing_group_not_qualified")

    def test_an_evaluation_that_no_longer_reads_the_latest_report_hands_off_nothing_until_evaluated_again(self):
        test, _, row, original = self.passed_group()
        first, _ = self.group_images(row, original)
        _, offer = self.commercial_versions(row)
        decision_id = self.handoff(row["id"], first, offer)
        # A newer full report, confirmed and not evaluated: the group sells 3 a day instead of 2.
        group_of = {e["entry_id"]: e["combination_id"] in original["combination_ids"] for e in row["handoff"]["entries"]}
        self.orders_report(test["id"], row["id"], days(date(2025, 3, 1), 7),
                           {b["ad_id"]: "3" if group_of[b["entry_id"]] else "0" for b in row["bindings"]})
        stale = self.options(row["id"])
        self.assertEqual((stale["assets"], stale["groups"]), ([], []))
        self.assertEqual([(e["decision_id"], e["current"], e["reason"]) for e in stale["existing"]],
                         [(decision_id, False, "marketing_evidence_stale")])
        self.assertEqual(self.recheck(decision_id), "marketing_evidence_stale")
        self.refused(row["id"], first, offer, "marketing_evidence_stale", evaluation_id=row["evaluation"]["id"])
        # Evaluated again the group still passes: confirming again writes a new record and leaves the old one.
        self.evaluate(row["id"])
        renewed = self.handoff(row["id"], first, offer)
        self.assertNotEqual(renewed, decision_id)
        self.assertEqual({e["decision_id"]: e["current"] for e in self.options(row["id"])["existing"]},
                         {decision_id: False, renewed: True})
        self.assertIsNotNone(self.records(decision_id)[0])

    def test_before_the_wait_for_attribution_is_over_nothing_is_handed_off(self):
        test, _, row = self.elements_ladder("byok", shared=True)
        original = row["snapshot"]["plan"]["groups"][0]
        # The round ran 1 to 7 March; on 10 March its orders are still being attributed.
        with self.today(date(2025, 3, 10), "byok"):
            row = self.play(test["id"], lambda _, group: {"purchases": "2" if group == original["id"] else "0"})
            self.assertEqual((row["evaluation"]["mature"], row["evaluation"]["current"]), (False, True))
            _, offer = self.commercial_versions(row)
            found = self.options(row["id"])
            self.assertEqual((found["assets"], found["groups"]), ([], []))
            self.refused(row["id"], self.group_images(row, original)[0], offer, "marketing_group_not_qualified")

    def test_a_group_handoff_is_never_a_reusable_combination_or_a_scale_candidate(self):
        _, _, row, original = self.passed_group()
        first, _ = self.group_images(row, original)
        _, offer = self.commercial_versions(row)
        decision_id = self.handoff(row["id"], first, offer)
        self.assertEqual(self.round_row(row["id"])["evaluation"]["confirmed_combinations"], [])
        self.assertEqual(self.recheck(decision_id, require_combination=True), "marketing_combination_not_confirmed")
        with tenant_session(self.context) as session:
            self.assertEqual(scale_block_reason(session, self.context, decision_id), "marketing_combination_not_confirmed")
            # No shared review is asked of such an ad (#419): the candidate list leaves it out because it is
            # no combination, and for no other reason.
            self.assertEqual(evaluate_winner_identity(session, self.context, decision_id=decision_id)[1], ())
            self.assertNotIn(decision_id, [item.decision_id for item in list_eligible_candidates(session, self.context)])
            with self.assertRaises(MarketingError) as refusal:
                current_evidence(session, self.context, row["evaluation"]["id"], first, require_combination=True)
            self.assertEqual(refusal.exception.code, "marketing_combination_not_confirmed")
        # The record itself says so: this exact image only.
        self.assertEqual(self.records(decision_id)[2]["scope"], "exact_asset_only")

    def test_a_handed_off_ad_that_may_no_longer_be_exported_is_refused_at_every_admission(self):
        _, project, row, original = self.passed_group(shared=False, orders="5")
        [image] = self.group_images(row, original)
        _, offer = self.commercial_versions(row)
        decision_id = self.handoff(row["id"], image, offer)
        before = self.written()
        self.assertIsNone(self.recheck(decision_id))
        # The user rejects the ad on its card afterwards: the frozen round is untouched, the ad may not leave.
        self.pass_ads(project, "c1_1", decision="rejected")
        self.assertTrue(self.round_row(row["id"])["evaluation"]["current"])
        # A rejection counts for leaving only where passing is checking (#380), as in production.
        self.assertIsNone(self.recheck(decision_id))
        self.enterContext(patch.object(config, "PASS_IS_CHECK_ENABLED", True))
        self.assertEqual(self.recheck(decision_id), "marketing_handoff_ad_not_exportable")
        # Localization's Worker asks before every paid step: its database role may read all the answer needs
        # (the suite's grant guard checks each statement sent as that role).
        with entered_as(WORKER_ROLE):
            self.assertEqual(self.recheck(decision_id), "marketing_handoff_ad_not_exportable")
        self.assertIn("marketing_handoff_ad_not_exportable", self.findings(decision_id))
        found = self.options(row["id"])
        self.assertEqual(found["assets"], [])
        [listed] = found["groups"][0]["assets"]
        self.assertEqual((listed["asset_version_id"], listed["available"], listed["reason"]),
                         (image, False, "marketing_handoff_ad_not_exportable"))
        self.assertEqual(listed["params"]["ads"][0]["asset_version_id"], image)
        self.assertEqual([(e["current"], e["reason"]) for e in found["existing"]],
                         [(False, "marketing_handoff_ad_not_exportable")])
        refusal = self.refused(row["id"], image, self.commercial_versions(row)[1], "marketing_handoff_ad_not_exportable")
        self.assertEqual((refusal["params"]["count"], refusal["params"]["ads"][0]["asset_version_id"]), (1, image))
        # What was written stays as it was, and the handoff stands again once the ad passes again.
        self.assertEqual(self.written()[0], before[0])
        self.assertEqual(self.records(decision_id)[0].id, decision_id)
        self.pass_ads(project, "c1_1")
        self.assertIsNone(self.recheck(decision_id))
        with entered_as(WORKER_ROLE):
            self.assertIsNone(self.recheck(decision_id))

    def test_the_round_s_own_attribution_window_and_a_long_placement_are_recorded_as_they_are(self):
        for window, expected in (("7d_click", (7, 0)), ("1d_view", (0, 1))):
            with self.subTest(window=window):
                self.context = self._make_context()
                self.use(self.context)
                test, row = self.step_two_round(window, LONG_PLACEMENT)
                plan = row["snapshot"]["plan"]
                self.assertEqual((row["snapshot"]["attribution_window"], plan["placement"]), (window, LONG_PLACEMENT))
                self.assertGreater(len(LONG_PLACEMENT), 40)
                [group] = plan["groups"]
                [image] = self.group_images(row, group)
                _, offer = self.commercial_versions(row)
                self.assertEqual([a["asset_version_id"] for a in self.options(row["id"])["assets"]], [image])
                decision_id = self.handoff(row["id"], image, offer)
                _, version, proof, _, projection, _ = self.records(decision_id)
                self.assertEqual((version.attribution_click_window_days, version.attribution_view_window_days), expected)
                self.assertEqual((version.placement, projection.placement), (LONG_PLACEMENT, LONG_PLACEMENT))
                self.assertEqual((proof["basis"], proof["group"]["id"], proof["project_id"]), ("group", group["id"], test["id"]))
                self.assertIsNone(self.recheck(decision_id))

    def test_a_placement_too_long_for_the_record_s_key_is_refused_and_nothing_is_written(self):
        # 720 Chinese characters are within the 2000 a placement may have and 2160 bytes: more than the unique
        # key of the projection holds on PostgreSQL, where the insert would fail.
        placement = "只投信息流和快拍，不投音频网络；" * 45
        self.assertTrue(len(placement) <= 2000 < len(placement.encode()))
        test, row = self.step_two_round("7d_click_1d_view", placement)
        [image] = self.group_images(row, row["snapshot"]["plan"]["groups"][0])
        _, offer = self.commercial_versions(row)
        # The read says so before anyone confirms.
        found = self.options(row["id"])
        self.assertEqual((found["assets"], found["offers"]), ([], []))
        self.assertEqual([(a["asset_version_id"], a["available"], a["reason"]) for a in found["groups"][0]["assets"]],
                         [(image, False, "handoff_placement_too_long")])
        self.refused(row["id"], image, offer, "handoff_placement_too_long")

    def test_a_record_the_single_ad_rule_wrote_for_this_round_does_not_stand_in_for_a_group_handoff(self):
        _, _, row, original = self.passed_group(shared=False, orders="5")
        [image] = self.group_images(row, original)
        _, offer = self.commercial_versions(row)
        # Before the group rule the API handed off an image of a test project's round that passed alone.
        with patch("app.marketing.evidence_handoff.group_judged", return_value=False):
            old = self.handoff(row["id"], image, offer, note="Passed alone")
        self.assertNotIn("basis", self.records(old)[2])
        self.assertEqual(self.recheck(old), "marketing_handoff_invalid")
        # Confirming under the group rule writes its own record instead of returning that one.
        renewed = self.handoff(row["id"], image, offer)
        self.assertNotEqual(renewed, old)
        self.assertEqual((self.records(renewed)[2]["basis"], self.recheck(renewed)), ("group", None))
        self.assertEqual(self.handoff(row["id"], image, offer), renewed)
        self.assertEqual({e["decision_id"]: (e["current"], e["reason"]) for e in self.options(row["id"])["existing"]},
                         {old: (False, "marketing_handoff_invalid"), renewed: (True, None)})

    def test_a_note_from_the_page_is_not_what_the_record_says(self):
        _, _, row, original = self.passed_group(shared=False, orders="5")
        [image] = self.group_images(row, original)
        _, offer = self.commercial_versions(row)
        proof = self.records(self.handoff(row["id"], image, offer, note="Typed on an old page"))[2]
        self.assertNotIn("Typed on an old page", proof["note"])
        self.assertIn(original["name"], proof["note"])
        # The confirmation itself is still required.
        other = self.commercial_versions(row)[1]
        self.assertEqual(self.handoff(row["id"], image, other, expect=422, confirms_tested_context=False)["code"],
                         "handoff_confirmation_required")


class GroupHandoffAccessTests(GroupHandoffFixtures):
    def setUp(self):
        super().setUp()
        _, self.project, self.row, original = self.passed_group(shared=False, orders="5")
        [self.image] = self.group_images(self.row, original)
        _, self.offer = self.commercial_versions(self.row)

    def post(self, offer=None):
        return self.client.post(f"/api/v1/marketing/rounds/{self.row['id']}/evidence-handoff",
                                headers=self.headers(self.row["revision"]),
                                json={"evaluation_id": self.row["evaluation"]["id"], "asset_version_id": self.image,
                                      "offer_version_id": offer or self.offer, "confirms_tested_context": True})

    def test_another_workspace_neither_reads_the_options_nor_confirms(self):
        before, owner = self.written(), self.context
        other = self._make_context()
        self.use(other)
        read = self.client.get(f"/api/v1/marketing/rounds/{self.row['id']}/evidence-handoff")
        self.assertEqual((read.status_code, read.json()["code"]), (404, "round_not_found"))
        written = self.post()
        self.assertEqual((written.status_code, written.json()["code"]), (404, "round_not_found"))
        missing = self.client.get("/api/v1/marketing/rounds/mround_missing/evidence-handoff").json()
        self.assertEqual({**read.json(), "trace_id": None}, {**missing, "trace_id": None})
        with tenant_session(other) as session:
            with self.assertRaises(MarketingError) as refusal:
                current_evidence(session, other, self.row["evaluation"]["id"], self.image)
            self.assertEqual(refusal.exception.code, "marketing_evidence_missing")
        self.use(owner)
        self.assertEqual(self.written(), before)
        # An offer of another Workspace is not one this round can be handed off with.
        self.context = other
        try:
            theirs = self.commercial_versions(self.row)[1]
        finally:
            self.context = owner
        refused = self.post(theirs)
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "handoff_commercial_version_unavailable"))
        self.assertEqual(self.written(), before)

    def test_a_request_without_a_verified_member_is_refused(self):
        before = self.written()
        app.dependency_overrides.pop(request_tenant_context)
        try:
            with patch.object(config, "LOCAL_IDENTITY_ENABLED", False):
                read = self.client.get(f"/api/v1/marketing/rounds/{self.row['id']}/evidence-handoff")
                written = self.post()
        finally:
            app.dependency_overrides[request_tenant_context] = lambda: self.context
        for response in (read, written):
            self.assertEqual((response.status_code, response.json()["code"]), (401, "delegated_identity_required"))
        self.assertEqual(self.written(), before)

    def test_a_workspace_without_current_authorization_confirms_nothing(self):
        before = self.written()
        with platform_session() as session:
            session.get(m.WorkspaceRecord, self.context.workspace_id).lifecycle = "suspended"
        try:
            refused = self.post()
        finally:
            with platform_session() as session:
                session.get(m.WorkspaceRecord, self.context.workspace_id).lifecycle = "active"
        self.assertEqual((refused.status_code, refused.json()["code"]), (403, "workspace_inactive"))
        self.assertEqual(self.written(), before)

    def test_the_handoff_records_are_only_added(self):
        decision_id = self.handoff(self.row["id"], self.image, self.offer)
        stored = self.records(decision_id)
        hashes = (stored[1].frozen_snapshot_hash, digest(stored[2]))
        self.pass_ads(self.project, "c1_1", decision="rejected")
        with patch.object(config, "PASS_IS_CHECK_ENABLED", True):
            self.assertEqual(self.recheck(decision_id), "marketing_handoff_ad_not_exportable")
        after = self.records(decision_id)
        self.assertEqual((after[1].frozen_snapshot_hash, digest(after[2])), hashes)
        self.assertEqual(digest(after[1].frozen_snapshot_json), after[1].frozen_snapshot_hash)


class HandoffWindowMigrationTests(unittest.TestCase):
    """The one migration of #418: an attribution window of only clicks or only views, and a placement as long as
    a test's, fit the frozen version and the projection. Going back refuses while such a row exists."""
    ROOT = Path(__file__).resolve().parents[1]
    PREVIOUS = "zzzd381a1b2c3"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="marketai-handoff-window-migration-")
        self.addCleanup(self.temp.cleanup)
        self.database = f"{self.temp.name}/migration.db"
        self.environment = {**os.environ, "MARKETAI_DATABASE_URL": f"sqlite:///{self.database}",
                            "MARKETAI_DATA_DIR": f"{self.temp.name}/data"}
        upgraded = self.alembic("upgrade", "head")
        self.assertEqual(upgraded.returncode, 0, upgraded.stderr)

    def alembic(self, *arguments):
        return subprocess.run([sys.executable, "-m", "alembic", *arguments], cwd=self.ROOT, env=self.environment,
                              capture_output=True, text=True, check=False)

    def insert(self, connection, key, click, view, placement="feed"):
        """A frozen version with the rows it points to: a migration checks every foreign key when it is done."""
        connection.execute("INSERT OR IGNORE INTO workspaces (id, name, default_currency, created_at, lifecycle,"
                           " budget_currency) VALUES ('ws_1', 'Acme Charge', 'USD', '2025-01-01', 'active', 'USD')")
        connection.execute("INSERT OR IGNORE INTO products (id, workspace_id, name, description, selling_points, audience,"
                           " brand_notes, ref_images, economics, revision, created_at, updated_at) VALUES ('prod_1', 'ws_1',"
                           " 'Acme Charge Home', '', '[]', '', '', '[]', '{}', 1, '2025-01-01', '2025-01-01')")
        for kind, version in (("product", "pv"), ("offer", "ov")):
            connection.execute("INSERT OR IGNORE INTO library_entries (id, workspace_id, entry_type, display_name, lifecycle,"
                               " created_at, updated_at) VALUES (?, 'ws_1', ?, ?, 'active', '2025-01-01', '2025-01-01')",
                               (f"lib_{kind}", kind, kind))
            connection.execute("INSERT OR IGNORE INTO library_versions (id, workspace_id, entry_id, entry_type, version_no,"
                               " content_json, content_hash, state, eligibility, validation_json, origin_command, published_by,"
                               " published_at, withdrawn_by, withdraw_reason) VALUES (?, 'ws_1', ?, ?, 1, '{}', 'h', 'effective',"
                               " 'eligible', '{}', 'publish', 'owner', '2025-01-01', '', '')", (version, f"lib_{kind}", kind))
        connection.execute("INSERT INTO experiments (id, workspace_id, product_id, name, state, revision, config_json,"
                           " metric_contract_hash, created_at) VALUES (?, 'ws_1', 'prod_1', ?, 'closed', 1, '{}', 'h',"
                           " '2025-01-08')", (f"exp_{key}", key))
        connection.execute(
            "INSERT INTO experiment_versions (id, workspace_id, experiment_id, canonicalization_version,"
            " frozen_snapshot_json, frozen_snapshot_hash, metric_contract_hash, market, placement,"
            " landing_page_evidence_hash, audience_snapshot_json, audience_snapshot_hash, daily_budget_amount,"
            " total_budget_cap, budget_currency, schedule_start_at, schedule_end_at, schedule_timezone,"
            " attribution_click_window_days, attribution_view_window_days, statistical_plan_json, statistical_plan_hash,"
            " marketing_vars_schema_version, product_version_id, offer_version_id, candidates_hash,"
            " concept_resolutions_hash, created_at) VALUES (?, 'ws_1', ?, 'marketing-handoff-v1', '{}', 'h', 'h', 'US', ?,"
            " 'h', '{}', 'h', 10, 70, 'USD', '2025-01-01', '2025-01-08', 'UTC', ?, ?, '{}', 'h', 'v', 'pv', 'ov', 'h', 'h',"
            " '2025-01-08')", (f"ver_{key}", f"exp_{key}", placement, click, view))

    def test_one_side_of_the_window_may_be_zero_and_never_both(self):
        with sqlite3.connect(self.database) as connection:
            self.insert(connection, "click_only", 7, 0, LONG_PLACEMENT)
            self.insert(connection, "view_only", 0, 1)
            self.insert(connection, "both", 7, 1)
            for click, view in ((0, 0), (-1, 1), (7, 91), (91, 1)):
                with self.assertRaises(sqlite3.IntegrityError, msg=(click, view)):
                    self.insert(connection, f"bad_{click}_{view}", click, view)

    def test_downgrade_restores_the_old_limits_when_no_row_needs_the_new_ones(self):
        with sqlite3.connect(self.database) as connection:
            self.insert(connection, "both", 7, 1)
        downgraded = self.alembic("downgrade", self.PREVIOUS)
        self.assertEqual(downgraded.returncode, 0, downgraded.stderr)
        with sqlite3.connect(self.database) as connection:
            with self.assertRaises(sqlite3.IntegrityError):
                self.insert(connection, "click_only", 7, 0)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM experiment_versions").fetchone()[0], 1)
        self.assertEqual(self.alembic("upgrade", "head").returncode, 0)

    def test_downgrade_refuses_while_a_row_needs_the_new_limits(self):
        for key, click, view, placement in (("zero", 7, 0, "feed"), ("long", 7, 1, LONG_PLACEMENT)):
            with self.subTest(row=key):
                with sqlite3.connect(self.database) as connection:
                    connection.execute("DELETE FROM experiment_versions")
                    self.insert(connection, key, click, view, placement)
                downgraded = self.alembic("downgrade", self.PREVIOUS)
                self.assertNotEqual(downgraded.returncode, 0)
                self.assertIn("handoffs recorded with", downgraded.stderr)
                with sqlite3.connect(self.database) as connection:
                    self.assertEqual(connection.execute("SELECT COUNT(*) FROM experiment_versions").fetchone()[0], 1)
