"""A pass is the check (#380; ``docs/superpowers/specs/2026-12-18-pass-is-check-design.md`` §5.2, §5.3, §5.5, §5.7).

One ``ideas_review.pass_ad`` records both the user's QC decision and the verification that makes the ad exportable.
The ads come from a real first batch on the fictional Acme Charge Home page of ``test_marketing_ideas_export``: claim 1
cites f1 (ads c1_1, c1_2), claim 2 cites f2, claim 3 cites f3 through an inference. Checks answer from a fake vision
model, drafting from the Controlled Mock planner. No paid call is made.

Every refusal is caught inside its own session, which is then committed: what a refused pass left behind would stay.

The reading the QC card shows (``ideas_review.review_dict``) and the pass are also tested over HTTP, the way the page
uses them: a pass sends back the copy hash and the check the reading gave.
"""
import unittest
from copy import deepcopy
from dataclasses import replace
from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import get_args
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from sqlalchemy import event, func, select

from app import config
from app.adapters.persistence.database import engine, platform_session, tenant_session
from app.adapters.persistence.models import AssetVersionRecord, AuditEventRecord, WorkspaceRecord
from app.generation.models import RunItemRecord
from app.library import service as library
from app.main import app
from app.marketing import ai_qc, auto_checks, ideas, ideas_checks, ideas_export, ideas_qc, ideas_review, service
from app.marketing.ai_qc_models import MarketingAIQCRecord
from app.marketing.ideas_contracts import AdReasonCode, IdeasReview
from app.marketing.models import (MarketingAdQcMarkRecord, MarketingIdeasExportRecord, MarketingProjectRecord,
                                  MarketingRevisionRecord)
from app.platform.http_identity import request_tenant_context
from app.platform.tenancy import system_context
from tests.test_marketing_auto_checks import AutoCheckFixtures
from tests.test_marketing_first_batch import check_report
from tests.test_marketing_ideas_copy import PLAIN, CopyCommands
from tests.test_marketing_ideas_export import FACTS, claims
from tests.test_marketing_ideas_photos import PaidPhotoFixtures, PhotoFixtures
from tests.test_marketing_ideas_revisions import RevisionFixtures

#: A look the check says is wrong, copy it read without confidence, and a claim it could not judge.
DOUBTS = {"product_fidelity": {"status": "fail", "rationale": "The plug has three pins, the reference has two."},
          "copy_consistent": {"confidence": "low"},
          "facts_supported": {"status": "unknown", "fact_ids": []}}


def reason(code):
    return {"code": code, "fact_ids": [], "finding_ids": []}


class ReviewFixtures(CopyCommands, RevisionFixtures):
    def setUp(self):
        super().setUp()
        for name in ("TEST_LADDER_ENABLED", "PASS_IS_CHECK_ENABLED"):
            patcher = patch.object(config, name, True)
            patcher.start()
            self.addCleanup(patcher.stop)

    def checked_with(self, project, **changes):
        """Run the queued real checks of ``project`` with a fake vision model whose answer has these ``changes``."""
        self.run_checks(project, AsyncMock(side_effect=lambda provider, model, credential, inputs, images:
                                           check_report(inputs, **changes)))
        return self.read_ideas(project)

    def version_of(self, project, combination_id):
        return self.ads(project)[combination_id]["asset_version_id"]

    def state_of(self, project, asset_version_id):
        ad = self.by_version(project)[asset_version_id]
        return ad["status"], self.reasons(ad)

    def confirmations(self, project):
        return {fact["id"]: fact["confirmation"] for fact in self.read_ideas(project)["understanding"]["facts"]}

    def seen(self, project, asset_version_id):
        """What the page shows of this ad now, as the pass sends it back: its copy and its newest check."""
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            recipe = next(recipe for version, recipe in ideas.project_ads(session, self.context, row)
                          if version.id == asset_version_id)
            call = ideas_checks.latest_by_asset(session, self.context, row.id).get(asset_version_id)
            return {"copy_hash": ideas_qc.copy_hash(ideas_qc.copy_of(row, recipe)), "check_id": call.id if call else "none"}

    def pass_ad(self, project, asset_version_id, seen=None):
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            mark = ideas_review.pass_ad(session, self.context, row, asset_version_id,
                                        **(seen or self.seen(project, asset_version_id)))
            session.expunge(mark)
            return mark

    def review(self, project):
        """The reading over HTTP: each ad by its image, in the order given."""
        response = self.client.get(f"/api/v1/marketing/ideas/{project['id']}/review")
        return self.read_review(project, response)

    def read_review(self, project, response):
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        IdeasReview.model_validate(body)
        self.assertEqual((body["project_id"], response.headers["etag"]), (project["id"], f'"{body["revision"]}"'))
        self.assertEqual(body["revision"], self.read_ideas(project)["revision"])
        self.assertNotIn("location", response.headers)
        return {ad["asset_version_id"]: ad for ad in body["ads"]}

    def card(self, project, combination_id):
        return self.review(project)[self.version_of(project, combination_id)]

    def post_pass(self, project, ad, key=None, **changes):
        """Pass the ad of a reading as the page does; ``changes`` alters the body (``None`` leaves a field out)."""
        body = {"notice": "pass_is_check", "copy_hash": ad["copy_hash"], "check_id": ad["check_id"] or "none", **changes}
        return self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{ad['asset_version_id']}/pass",
                                json={k: v for k, v in body.items() if v is not None},
                                headers={"Idempotency-Key": key or uuid4().hex})

    def old_command(self, project, asset_version_id, decision="passed"):
        """The QC command of before #380, over HTTP: today's page sends it, and a rejection still goes through it."""
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{asset_version_id}/qc",
                                    json={"decision": decision, "reasons": ["unusable"] if decision == "rejected" else [],
                                          "note": ""}, headers={"Idempotency-Key": uuid4().hex})
        self.assertEqual(response.status_code, 200, response.text)

    def marks(self, project):
        with tenant_session(self.context) as session:
            rows = session.scalars(select(MarketingAdQcMarkRecord).where(
                MarketingAdQcMarkRecord.workspace_id == self.context.workspace_id,
                MarketingAdQcMarkRecord.project_id == project["id"])
                .order_by(MarketingAdQcMarkRecord.created_at, MarketingAdQcMarkRecord.id)).all()
            for row in rows:
                session.expunge(row)
            return rows

    def events(self, project, event_type):
        with tenant_session(self.context) as session:
            return session.scalars(select(AuditEventRecord.details_json).where(
                AuditEventRecord.resource_id == project["id"], AuditEventRecord.event_type == event_type)
                .order_by(AuditEventRecord.created_at, AuditEventRecord.id)).all()

    def recorded(self, project):
        """Everything a pass can write: its records, the project itself, the audit trail and the product's versions."""
        with tenant_session(self.context) as session:
            def count(model, **filters):
                return session.scalar(select(func.count()).select_from(model).where(
                    model.workspace_id == self.context.workspace_id, *(getattr(model, k) == v for k, v in filters.items())))
            row = session.get(MarketingProjectRecord, project["id"])
            written = {"marks": count(MarketingAdQcMarkRecord), "records": count(MarketingIdeasExportRecord),
                       "revisions": count(MarketingRevisionRecord), "events": count(AuditEventRecord),
                       "revision": row.revision, "understanding": row.understanding_json}
        written["versions"] = [version.id for version in self.product_versions(project)[0]]
        return written

    def refused(self, project, asset_version_id, code, *, seen=None, status=409):
        """The refusal of a pass, after checking that nothing was written although its session was committed."""
        before, seen = self.recorded(project), seen or self.seen(project, asset_version_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            with self.assertRaises(service.MarketingError) as caught:
                ideas_review.pass_ad(session, self.context, row, asset_version_id, **seen)
            self.assertEqual((caught.exception.code, caught.exception.status), (code, status))
            # The caller's own row is as it was too, not one step ahead of the database.
            self.assertEqual((row.revision, row.understanding_json), (before["revision"], before["understanding"]))
        self.assertEqual(self.recorded(project), before)
        return caught.exception


class PlacementTests(unittest.TestCase):
    """Which reasons stop a pass and which one settles: every reason has exactly one place (plan D3)."""

    def test_every_reason_is_placed(self):
        codes = set(get_args(AdReasonCode))
        self.assertEqual(ideas_review.SETTLED_BY_PASS,
                         {"facts_unverified", "appearance_unconfirmed", "findings_open", "pass_outdated", "not_passed"})
        blocking = {code for code in codes if ideas_review.blocks_pass([reason(code)]) is not None}
        self.assertEqual(codes - blocking, ideas_review.SETTLED_BY_PASS | {"photo_unverified", "rejected"})

    def test_what_stops_a_pass_is_named_by_the_first_thing_to_do(self):
        self.assertIsNone(ideas_review.blocks_pass([]))
        names = {"ideas_changed": "needs_redo", "facts_changed": "needs_redo", "facts_removed": "needs_redo",
                 "photo_unavailable": "needs_redo", "image_blocked": "needs_redo",
                 "check_in_progress": "check_in_progress", "image_check_in_progress": "check_in_progress",
                 "check_uncertain": "check_uncertain", "check_failed": "check_failed", "check_missing": "check_missing",
                 "check_outdated": "check_outdated"}
        for code, name in names.items():
            self.assertEqual(ideas_review.blocks_pass([reason("facts_unverified"), reason(code)]), name)
        # Whatever order the status lists them in, the first of these is the one shown.
        order = ["facts_changed", "image_check_in_progress", "check_uncertain", "check_failed", "check_missing", "check_outdated"]
        for index, code in enumerate(order):
            self.assertEqual(ideas_review.blocks_pass([reason(c) for c in reversed(order[index:])]), names[code])

    def test_a_pass_counts_until_something_passing_settles_is_open(self):
        passed, rejected = SimpleNamespace(decision="passed"), SimpleNamespace(decision="rejected")
        self.assertEqual(ideas_review.pass_state(None, [reason("facts_unverified")]), "none")
        self.assertEqual(ideas_review.pass_state(rejected, [reason("rejected")]), "rejected")
        self.assertEqual(ideas_review.pass_state(passed, []), "counts")
        for code in get_args(AdReasonCode):
            self.assertEqual(ideas_review.pass_state(passed, [reason(code)]),
                             "confirm_again" if code in ideas_review.SETTLED_BY_PASS else "counts", code)


class PassTests(ReviewFixtures):
    def test_a_pass_makes_the_ad_exportable(self):
        project = self.made("byok")
        self.start_checks(project, "byok")
        project = self.checked_with(project, **DOUBTS)
        ad = self.ads(project)["c1_1"]
        self.assertEqual(sorted(f["status"] for f in ad["check"]["findings"]), ["fail", "unknown", "unknown"])
        self.assertEqual((ad["status"], self.reasons(ad)),
                         ("draft", ["facts_unverified", "appearance_unconfirmed", "findings_open"]))
        self.assertEqual(self.product_versions(project)[0], [])
        asset_id, seen = ad["asset_version_id"], self.seen(project, ad["asset_version_id"])

        mark = self.pass_ad(project, asset_id, seen)

        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))
        self.assertEqual(self.confirmations(project), {"f1": "confirmed", "f2": "unconfirmed", "f3": "unconfirmed", "f4": "unconfirmed"})
        self.assertEqual(self.read_ideas(project)["revision"], project["revision"] + 1)
        stored, = self.marks(project)
        self.assertEqual((stored.id, stored.asset_version_id, stored.decision, stored.reasons_json, stored.note, stored.actor_id),
                         (mark.id, asset_id, "passed", [], "", self.context.initiator_id))
        self.assertEqual(stored.covers_json, seen)
        self.assertEqual(seen["check_id"], ad["check"]["id"])
        record, = self.records(project, "verification")
        findings = [{"asset_version_id": asset_id, "check_id": ad["check"]["id"],
                     "finding_ids": ["copy_consistent", "facts_supported", "product_fidelity"]}]
        self.assertEqual(record.content_json, {"facts": [{"id": "f1", "hash": ideas_export.fact_hash(FACTS[0])}],
                                               "appearance": [asset_id], "findings": findings, "qc_mark_id": mark.id})
        version, = self.product_versions(project)[0]
        self.assertEqual(version.content_json["selling_points"], [FACTS[0]["statement"]])
        self.assertEqual((record.project_revision, record.content_hash, record.actor_id, record.library_version_id),
                         (project["revision"] + 1, service.digest(record.content_json), self.context.initiator_id, version.id))
        self.assertEqual(self.events(project, "marketing.ad_qc_recorded"),
                         [{"asset_version_id": asset_id, "decision": "passed", "reasons": [], "verification_id": record.id}])
        self.assertEqual(self.events(project, "marketing.ideas_verified"),
                         [{"record_id": record.id, "revision": project["revision"] + 1, "fact_ids": ["f1"], "appearance": [asset_id],
                           "findings": findings, "photo_ids": [], "rejected_photo_ids": [], "audience_confirmed": False,
                           "library_version_id": version.id}])
        # The other ad of the claim stands on the same fact, and still needs its own pass.
        self.assertEqual(self.state_of(project, self.version_of(project, "c1_2")),
                         ("draft", ["appearance_unconfirmed", "findings_open"]))

    def test_the_second_ad_on_the_same_facts_passes_without_a_refresh(self):
        project = self.checked_ads()
        first, second = self.version_of(project, "c1_1"), self.version_of(project, "c1_2")
        seen = {asset_id: self.seen(project, asset_id) for asset_id in (first, second)}  # both read before either pass
        self.pass_ad(project, first, seen[first])
        self.assertEqual(self.read_ideas(project)["revision"], project["revision"] + 1)
        mark = self.pass_ad(project, second, seen[second])
        self.assertEqual(self.read_ideas(project)["revision"], project["revision"] + 1)
        self.assertEqual([self.state_of(project, asset_id) for asset_id in (first, second)], [("exportable", [])] * 2)
        # The fact was checked already, and is still named: the record says what this pass stood on.
        one, two = self.records(project, "verification")
        self.assertEqual(two.content_json["facts"], one.content_json["facts"])
        self.assertEqual((two.content_json["appearance"], two.content_json["qc_mark_id"]), ([second], mark.id))
        self.assertEqual((two.project_revision, two.library_version_id), (project["revision"] + 1, one.library_version_id))
        self.assertEqual([stored.asset_version_id for stored in self.marks(project)], [first, second])

    def test_passing_again_when_the_pass_already_counts_adds_nothing(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        first = self.pass_ad(project, asset_id)
        before = self.recorded(project)
        self.assertEqual(self.pass_ad(project, asset_id).id, first.id)
        self.assertEqual(self.recorded(project), before)
        # The page showed another check: it has to read the ad again first, also when its pass already counts.
        stale = {**self.seen(project, asset_id), "check_id": "aiqc_other"}
        refusal = self.refused(project, asset_id, "ad_changed", seen=stale)
        self.assertEqual(refusal.params, {"asset_version_id": asset_id})

    def test_an_old_pass_verified_before_download_already_counts(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        self.old_command(project, asset_id)
        self.verify(project, fact_ids=["f1"], ads=["c1_1"])
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))
        before = self.recorded(project)
        self.assertIsNone(self.pass_ad(project, asset_id).covers_json)
        self.assertEqual(self.recorded(project), before)

    def test_the_ads_own_look_confirmed_before_download_counts(self):
        # An ad made without a photo, its fact checked by the pass of a sibling: the one thing this record names is its look.
        project = self.checked_ads("byok")
        self.pass_ad(project, self.version_of(project, "c1_1"))
        asset_id = self.version_of(project, "c1_2")
        self.assertEqual(self.state_of(project, asset_id), ("draft", ["appearance_unconfirmed", "findings_open"]))
        self.verify(project, ads=["c1_2"], findings=[])
        self.assertEqual(self.records(project, "verification")[-1].content_json,
                         {"facts": [], "appearance": [asset_id], "findings": []})
        self.assertEqual((self.state_of(project, asset_id), self.card(project, "c1_2")["pass_state"]), (("exportable", []), "none"))

    def test_an_old_pass_is_confirmed_by_passing_again(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        self.old_command(project, asset_id)
        # The old command checks nothing, with the switch on too, and its audit event names no verification.
        self.assertEqual(self.records(project, "verification"), [])
        self.assertEqual(self.state_of(project, asset_id)[1], ["facts_unverified", "appearance_unconfirmed", "findings_open"])
        seen = self.seen(project, asset_id)
        mark = self.pass_ad(project, asset_id, seen)
        old, new = self.marks(project)
        self.assertEqual((old.covers_json, new.id, new.covers_json), (None, mark.id, seen))
        record, = self.records(project, "verification")
        self.assertEqual(record.content_json["qc_mark_id"], mark.id)
        self.assertEqual(["verification_id" in details for details in self.events(project, "marketing.ad_qc_recorded")], [False, True])
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))

    def test_a_rejected_ad_may_be_passed_without_taking_the_rejection_back(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        self.old_command(project, asset_id, "rejected")
        self.assertIn("rejected", self.state_of(project, asset_id)[1])
        self.pass_ad(project, asset_id)
        self.assertEqual([mark.decision for mark in self.marks(project)], ["rejected", "passed"])
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))


class PhotoPassTests(ReviewFixtures, PhotoFixtures):
    def test_a_pass_with_an_unchecked_photo_waits_for_the_photo(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        self.assertIn("photo_unverified", self.state_of(project, asset_id)[1])
        self.pass_ad(project, asset_id)
        self.assertEqual(self.state_of(project, asset_id), ("draft", ["photo_unverified"]))
        self.assertEqual({photo["status"] for photo in self.read_ideas(project)["photos"]}, {"unverified"})
        self.decide(project, photo_ids=[photo["photo_id"] for photo in self.read_ideas(project)["photos"]])
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))
        self.assertEqual(len(self.marks(project)), 1)

    def test_a_photo_ad_records_no_appearance(self):
        project = self.checked_ads()
        ad = self.ads(project)["c1_1"]
        self.assertTrue(ad["used_product_photo"])
        mark = self.pass_ad(project, ad["asset_version_id"])
        record, = self.records(project, "verification")
        self.assertEqual(record.content_json, {
            "facts": [{"id": "f1", "hash": ideas_export.fact_hash(FACTS[0])}], "appearance": [],
            "findings": [{"asset_version_id": ad["asset_version_id"], "check_id": ad["check"]["id"],
                          "finding_ids": sorted(f["check_id"] for f in ad["check"]["findings"])}], "qc_mark_id": mark.id})


class RefusedPassTests(ReviewFixtures):
    def blocked(self, project, combination_id, name):
        asset_id = self.version_of(project, combination_id)
        refusal = self.refused(project, asset_id, "ad_not_passable")
        self.assertEqual(refusal.params, {"asset_version_id": asset_id, "blocked_by": name})

    def test_passing_is_refused_when_it_would_not_help(self):
        project = self.made("byok")
        self.blocked(project, "c1_1", "check_missing")
        self.start_checks(project, "byok")
        self.blocked(project, "c1_1", "check_in_progress")
        self.run_checks(project, AsyncMock(return_value={"summary": "Everything passes", "findings": []}))
        self.blocked(project, "c1_1", "check_failed")
        self.start_checks(project, "byok")
        self.run_checks(project, AsyncMock(side_effect=TimeoutError("provider response missing")))
        self.blocked(project, "c1_1", "check_uncertain")

    def test_an_ad_to_make_again_or_checked_on_other_facts_is_refused(self):
        project = self.checked_ads()
        with tenant_session(self.context) as session:
            # c2_1's check was made when f2 read differently; c3_1's image is still in its generation's own check.
            ads = {cid: ad["asset_version_id"] for cid, ad in self.ads(project).items()}
            call = session.scalar(select(MarketingAIQCRecord).where(MarketingAIQCRecord.asset_version_id == ads["c2_1"]))
            understanding = call.input_json["understanding"]
            call.input_json = {**call.input_json, "understanding": {**understanding, "facts": [
                {**fact, "statement": "It balances the load."} if fact["id"] == "f2" else fact for fact in understanding["facts"]]}}
            session.get(RunItemRecord, session.get(AssetVersionRecord, ads["c3_1"]).producing_run_item_id).state = "qc_pending"
        self.blocked(project, "c2_1", "check_outdated")
        self.blocked(project, "c3_1", "check_in_progress")
        self.edit_facts(project, self.set_fact("f1", statement="Charging can be scheduled from the Acme Charge app at night."))
        self.assertEqual(self.reasons(self.ads(project)["c1_1"])[0], "facts_changed")
        self.blocked(project, "c1_1", "needs_redo")

    def test_a_pass_of_other_copy_is_refused(self):
        project = self.finished("byok")
        creative_id, asset_id = self.uploaded(project)
        self.place(project, creative_id, "c2_2")
        self.start_checks(project, "byok")
        self.checked_with(project)
        stale = self.seen(project, asset_id)
        self.edit_copy(project, "c2_2", *PLAIN)  # in another tab, while the page still shows the old copy
        refusal = self.refused(project, asset_id, "ad_changed", seen=stale)
        self.assertEqual(refusal.params, {"asset_version_id": asset_id})
        mark = self.pass_ad(project, asset_id)
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))
        # The copy changes after the pass: the pass no longer counts, and passing again confirms the new copy (§5.7).
        self.edit_copy(project, "c2_2")
        self.assertEqual(self.state_of(project, asset_id), ("draft", ["pass_outdated"]))
        seen = self.seen(project, asset_id)
        again = self.pass_ad(project, asset_id, seen)
        self.assertEqual([stored.id for stored in self.marks(project)], [mark.id, again.id])
        self.assertEqual(again.covers_json, seen)
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))

    def test_the_copy_is_compared_as_it_is_once_the_project_is_held(self):
        project = self.finished("byok")
        creative_id, asset_id = self.uploaded(project)
        self.place(project, creative_id, "c2_2")
        self.start_checks(project, "byok")
        self.checked_with(project)
        stale = self.seen(project, asset_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            self.edit_copy(project, "c2_2", *PLAIN)  # committed after this command read the project, before it locked it
            with self.assertRaises(service.MarketingError) as caught:
                ideas_review.pass_ad(session, self.context, row, asset_id, **stale)
            self.assertEqual(caught.exception.code, "ad_changed")
        self.assertEqual(self.marks(project), [])

    def test_a_pass_of_another_check_is_refused(self):
        project = self.made("byok")
        self.start_checks(project, "byok")
        self.run_checks(project, AsyncMock(return_value={"summary": "Everything passes", "findings": []}))
        asset_id = self.version_of(project, "c1_1")
        stale = self.seen(project, asset_id)
        self.start_checks(project, "byok")  # checked again in another tab, and this time it answered
        self.checked_with(project)
        refusal = self.refused(project, asset_id, "ad_changed", seen=stale)
        self.assertEqual(refusal.params, {"asset_version_id": asset_id})
        self.pass_ad(project, asset_id)
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))

    def test_the_switch_off_refuses(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        with patch.object(config, "PASS_IS_CHECK_ENABLED", False):
            self.refused(project, asset_id, "pass_is_check_off")

    def test_an_inactive_workspace_cannot_pass(self):
        project = self.checked_ads()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        with platform_session() as session:
            session.get(WorkspaceRecord, self.context.workspace_id).lifecycle = "suspended"
        # One ad has a fact to check, the other none: the second would write without moving the project on.
        for combination_id in ("c2_1", "c1_2"):
            self.refused(project, self.version_of(project, combination_id), "workspace_inactive", status=403)

    def test_an_unpublishable_product_leaves_nothing_of_the_pass(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        with patch("app.library.service.publish_content_in_transaction",
                   side_effect=library.LibraryConflict("The entry was archived.", code="entry_archived")) as publish:
            refusal = self.refused(project, asset_id, "verified_product_unpublishable")
        self.assertEqual((publish.call_count, refusal.params), (1, {"reason": "entry_archived"}))
        self.pass_ad(project, asset_id)
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))

    def test_a_fact_is_checked_only_with_its_quote_in_the_source(self):
        project = self.checked_ads()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            row.source_text = row.source_text.replace(FACTS[1]["source_quote"], "")
        self.refused(project, self.version_of(project, "c2_1"), "fact_source_missing", status=422)
        self.pass_ad(project, self.version_of(project, "c1_2"))  # it checks nothing new, so nothing is asked again

    def test_another_workspace_cannot_pass(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        seen, before = self.seen(project, asset_id), self.recorded(project)
        other = self._make_context()
        with tenant_session(other) as session:
            with self.assertRaises(service.MarketingError) as caught:
                ideas.get_ideas_project(session, other, project["id"])
            self.assertEqual((caught.exception.code, caught.exception.status), ("marketing_project_not_found", 404))
            # SQLite has no RLS: the service's own workspace filter keeps the ad out of reach, and so does a project of theirs.
            theirs = ideas.create_ideas_project(session, other, product_id=self.product(other),
                                                source_text="Schedule charging from the Acme Charge app.",
                                                market="United States", ad_language="en-US")
            for row in (SimpleNamespace(id=project["id"]), theirs):
                with self.assertRaises(service.MarketingError) as caught:
                    ideas_review.pass_ad(session, other, row, asset_id, **seen)
                self.assertEqual((caught.exception.code, caught.exception.status), ("ad_not_found", 404))
        with tenant_session(other) as session:
            for model in (MarketingAdQcMarkRecord, MarketingIdeasExportRecord):
                self.assertEqual(session.scalar(select(func.count()).select_from(model).where(
                    model.workspace_id == other.workspace_id)), 0)
        self.assertEqual(self.recorded(project), before)


class NotPassedTests(ReviewFixtures, PaidPhotoFixtures):
    """An ad nobody passed leaves only on its own check before download (§2, §5.5, §5.7). These ads were made with a
    product photo and their checks found nothing, so what a pass of one settles (its fact) is all the next one needs."""

    def photo_ids(self, project):
        return [photo["photo_id"] for photo in self.read_ideas(project)["photos"]]

    def library_link(self, asset_version_id):
        return self.client.post(f"/api/v1/generation/asset-versions/{asset_version_id}/download-intent", headers=self.headers())

    def refused_by_the_library(self, asset_version_id, codes):
        refused = self.library_link(asset_version_id)
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "ads_not_exportable"))
        listed, = refused.json()["params"]["ads"]
        self.assertEqual((listed["asset_version_id"], listed["status"], self.reasons(listed)), (asset_version_id, "draft", codes))

    def sibling_passed(self):
        """c1_1 is passed, its photos checked: c1_2 stands on the same fact and the same photos, and nobody judged it."""
        project = self.finished("byok")
        self.assertEqual({tuple(self.reasons(ad)) for ad in self.ads(project).values()}, {("facts_unverified", "photo_unverified")})
        passed, other = self.version_of(project, "c1_1"), self.version_of(project, "c1_2")
        self.pass_ad(project, passed)
        # Beside a reason a pass does not settle; that one alone stays on the ad that was passed.
        self.assertEqual(self.state_of(project, passed), ("draft", ["photo_unverified"]))
        self.assertEqual(self.state_of(project, other), ("draft", ["photo_unverified", "not_passed"]))
        self.decide(project, photo_ids=self.photo_ids(project))
        self.assertEqual(self.state_of(project, passed), ("exportable", []))
        return project, other

    def edited(self, project, combination_id):
        """A new version of the ad (a free crop, which keeps its photos and facts), and a check that finds nothing."""
        self.crop(project, combination_id)
        self.drain(job_types=("marketing.image_edit",))
        version, = self.by_origin(project, "image_edit")
        waiting = self.state_of(project, version["asset_version_id"])
        self.start_checks(project, "byok")
        self.checked_with(project)
        return version["asset_version_id"], waiting

    def test_a_pass_of_another_ad_on_the_same_fact_lets_nothing_else_leave(self):
        project, other = self.sibling_passed()
        self.assertEqual(self.state_of(project, other), ("draft", ["not_passed"]))
        self.refused_by_the_library(other, ["not_passed"])
        card = self.card(project, "c1_2")
        self.assertEqual((card["pass_state"], card["blocked_by"], card["exportable"]), ("none", None, False))
        mark = self.pass_ad(project, other)
        self.assertEqual(self.state_of(project, other), ("exportable", []))
        self.assertEqual(self.card(project, "c1_2")["pass_state"], "counts")
        self.assertEqual(self.records(project, "verification")[-1].content_json["qc_mark_id"], mark.id)
        self.assertEqual(self.library_link(other).status_code, 201)

    def test_a_pass_of_the_old_command_is_confirmed_by_passing_again(self):
        project, other = self.sibling_passed()
        self.old_command(project, other)
        self.assertEqual(self.state_of(project, other), ("draft", ["not_passed"]))
        self.assertEqual((self.card(project, "c1_2")["pass_state"], self.card(project, "c1_2")["blocked_by"]), ("confirm_again", None))
        self.pass_ad(project, other)
        self.assertEqual([bool(mark.covers_json) for mark in self.marks(project)], [True, False, True])
        self.assertEqual((self.state_of(project, other), self.card(project, "c1_2")["pass_state"]), (("exportable", []), "counts"))

    def test_only_the_rejection_is_named_on_a_rejected_ad(self):
        project, other = self.sibling_passed()
        self.old_command(project, other, "rejected")
        self.assertEqual(self.state_of(project, other), ("draft", ["rejected"]))

    def test_the_ads_own_fact_checked_before_download_counts(self):
        project, other = self.sibling_passed()
        self.decide(project, fact_ids=["f1"])
        self.assertEqual((self.state_of(project, other), self.card(project, "c1_2")["pass_state"]), (("exportable", []), "none"))
        self.old_command(project, other)
        self.assertEqual((self.state_of(project, other), self.card(project, "c1_2")["pass_state"]), (("exportable", []), "counts"))

    def test_the_ads_own_findings_accepted_before_download_count(self):
        project = self.made("byok")
        self.start_checks(project, "byok")
        project = self.checked_with(project, copy_consistent={"confidence": "low"})
        other = self.version_of(project, "c1_2")
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.decide(project, photo_ids=self.photo_ids(project))
        # What passing would settle is named instead of "not passed": both say to pass it.
        self.assertEqual(self.state_of(project, other), ("draft", ["findings_open"]))
        self.decide(project, accept=["c1_2"])
        self.assertEqual(self.state_of(project, other), ("exportable", []))

    def test_a_check_before_download_of_something_else_does_not_count(self):
        project, other = self.sibling_passed()
        self.decide(project, photo_ids=self.photo_ids(project))  # only photos
        self.verify_audience(project)
        self.decide(project, fact_ids=["f2", "f4"])  # facts this ad does not cite
        self.assertEqual(self.state_of(project, other), ("draft", ["not_passed"]))
        self.assertEqual(self.state_of(project, self.version_of(project, "c2_1")), ("exportable", []))

    def verify_audience(self, project):
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/verification", json={"audience_confirmed": True},
                                    headers=self.headers(self.read_ideas(project)["revision"]))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(set(self.records(project, "verification")[-1].content_json), {"facts", "appearance", "findings", "audience"})

    def test_a_check_before_download_older_than_the_image_does_not_count(self):
        project = self.finished("byok")
        self.decide(project, photo_ids=self.photo_ids(project), fact_ids=["f1", "f2", "f3"])
        self.assertEqual(self.state_of(project, self.version_of(project, "c1_1")), ("exportable", []))
        new, waiting = self.edited(project, "c1_1")
        self.assertEqual((waiting, self.state_of(project, new)), (("draft", ["check_missing", "not_passed"]), ("draft", ["not_passed"])))
        record, = self.records(project, "verification")

        def recorded_after_the_image(**gap):
            with tenant_session(self.context) as session:
                made = session.get(AssetVersionRecord, new).created_at
                session.get(MarketingIdeasExportRecord, record.id).created_at = made + timedelta(**gap)
            return self.state_of(project, new)
        self.assertEqual(recorded_after_the_image(microseconds=-1), ("draft", ["not_passed"]))
        self.assertEqual(recorded_after_the_image(), ("exportable", []))

    def test_an_ad_to_make_again_is_not_also_to_be_passed(self):
        project, other = self.sibling_passed()
        self.edit_facts(project, self.set_fact("f1", statement="Charging can be scheduled from the Acme Charge app at night."))
        self.assertEqual(self.state_of(project, other), ("needs_redo", ["facts_changed", "check_outdated"]))

    def test_with_the_switch_off_it_leaves_as_today(self):
        project, other = self.sibling_passed()
        with patch.object(config, "PASS_IS_CHECK_ENABLED", False):
            self.assertEqual(self.state_of(project, other), ("exportable", []))
            self.assertEqual(self.library_link(other).status_code, 201)

    def test_the_verifications_are_read_once_however_many_ads_there_are(self):
        project, _ = self.sibling_passed()
        reads = {}
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            states = ideas_export.photo_states(session, self.context, row)
            ads = ideas.project_ads(session, self.context, row)

            def count(connection, cursor, statement, *rest):
                for table in ("marketing_ideas_export_records", "marketing_ad_qc_marks"):
                    reads[table] += f"FROM {table}" in statement
            event.listen(engine, "before_cursor_execute", count)
            try:
                for on, some, marks in ((True, ads, 1), (True, ads[:1], 1), (False, ads, 0)):
                    reads.update(marketing_ideas_export_records=0, marketing_ad_qc_marks=0)
                    with patch.object(config, "PASS_IS_CHECK_ENABLED", on):
                        ideas_export.statuses(session, self.context, row, ads=some, states=states)
                    # What these ideas' verifications confirmed, and what those of the whole product say of its photos.
                    self.assertEqual(reads, {"marketing_ideas_export_records": 2, "marketing_ad_qc_marks": marks})
            finally:
                event.remove(engine, "before_cursor_execute", count)


class RedoAfterPassTests(ReviewFixtures):
    """Passing accepts what the check found, so that the ad may leave; making the ad again is still told of it (§5.5)."""
    FIX = "Draw the plug with two pins."

    def doubted(self):
        project = self.made("byok")
        self.start_checks(project, "byok")
        return self.checked_with(project, copy_consistent={"confidence": "low"}, product_fidelity={
            "status": "fail", "rationale": "The plug has three pins, the reference has two.", "suggested_fix": self.FIX})

    def redo(self, project, combination_id, **options):
        """Prepare the paid redo as the page does: without a note, before anything else is asked of the user."""
        return self.feedback(project, combination_id, **{"note": "", "provider": "openai", "model": "gpt-image-2", **options})

    def assert_told(self, project, combination_id):
        draft = self.redo(project, combination_id)
        self.assertEqual(draft["finding_ids"], ["product_fidelity", "copy_consistent"])
        prompt = self.client.get(f"/api/v1/generation/drafts/{draft['draft_id']}").json()["selectors"]["prompt"]
        self.assertIn(self.FIX, prompt)

    def test_the_redo_of_a_passed_ad_carries_what_its_check_found(self):
        project = self.doubted()
        asset_id = self.version_of(project, "c1_1")
        self.pass_ad(project, asset_id)
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))
        # The page prepares the draft first and records the rejection once the user confirms its price.
        self.assert_told(project, "c1_1")
        self.old_command(project, asset_id, "rejected")
        self.assertEqual(self.state_of(project, asset_id), ("draft", ["rejected"]))
        self.assert_told(project, "c1_1")

    def test_a_finding_accepted_in_the_check_before_download_stays_out(self):
        project = self.doubted()

        def accept(combination_id, *finding_ids):
            ad = self.ads(project)[combination_id]
            self.verify(project, findings=[{"asset_version_id": ad["asset_version_id"], "check_id": ad["check"]["id"],
                                            "finding_ids": list(finding_ids)}])
        # Whether a pass accepted it too, before or after.
        accept("c1_1", "product_fidelity")
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.pass_ad(project, self.version_of(project, "c2_1"))
        accept("c2_1", "product_fidelity")
        for combination_id in ("c1_1", "c2_1"):
            self.assertEqual(self.redo(project, combination_id)["finding_ids"], ["copy_consistent"], combination_id)
        accept("c3_1", "product_fidelity", "copy_consistent")
        self.assertEqual(self.redo(project, "c3_1", expect=422)["code"], "feedback_required")


class PassWhileDraftingTests(ReviewFixtures):
    def test_passing_while_ideas_are_being_drafted(self):
        project = self.finished()
        first, same_fact, new_fact = (self.version_of(project, cid) for cid in ("c1_1", "c1_2", "c2_1"))
        self.pass_ad(project, first)
        call = self.add(project, {"kind": "expression", "angle_id": "a1"})
        drafting = self.read_ideas(project)
        self.assertEqual((drafting["latest_call"]["id"], drafting["latest_call"]["state"]), (call["id"], "queued"))

        # Nothing new to check: the pass goes through and the project stays at the revision the draft was asked for.
        published = [version.id for version in self.product_versions(project)[0]]
        self.pass_ad(project, same_fact)
        self.assertEqual(self.state_of(project, same_fact), ("exportable", []))
        self.assertEqual(self.read_ideas(project)["revision"], drafting["revision"])
        # An addition rewrites no fact: what was checked stays in the product's version.
        versions = self.product_versions(project)[0]
        self.assertEqual([version.id for version in versions], published)
        self.assertEqual(versions[-1].content_json["selling_points"], [FACTS[0]["statement"]])
        self.assertEqual(self.records(project, "verification")[-1].project_revision, drafting["revision"])
        # A fact to check would change what the draft was asked for: it waits, and nothing is written.
        self.refused(project, new_fact, "planning_in_progress")

        self.drain(job_types=("marketing.plan",))
        after = self.read_ideas(project)
        self.assertEqual((after["latest_call"]["id"], after["latest_call"]["state"]), (call["id"], "succeeded"))
        ways = {doc: next(a for a in read["ideas"]["angles"] if a["id"] == "a1")["expressions"]
                for doc, read in (("before", drafting), ("after", after))}
        self.assertEqual((len(ways["before"]), len(ways["after"])), (2, 3))
        self.assertEqual([self.state_of(project, asset_id) for asset_id in (first, same_fact)], [("exportable", [])] * 2)
        self.pass_ad(project, new_fact)
        self.assertEqual(self.state_of(project, new_fact), ("exportable", []))

    def passed_while_redrafted(self, state):
        # Asking for a new understanding takes this project's facts out of the product's version (#198); a pass given
        # while it is being drafted checks nothing new, and does not put them back.
        project = self.finished()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [FACTS[0]["statement"]])
        call = self.drafted_call(self.read_ideas(project), "understanding")
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [])
        self.call_state(call, state)
        self.pass_ad(project, self.version_of(project, "c1_2"))
        self.assertEqual(len(self.marks(project)), 2)
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [])
        return project, call

    def test_a_pass_publishes_no_fact_of_an_understanding_nobody_knows_the_outcome_of(self):
        self.passed_while_redrafted("uncertain")

    def test_a_pass_never_publishes_facts_about_to_come_back_unchecked(self):
        project, call = self.passed_while_redrafted("queued")
        self.execute(call)
        self.assertEqual(set(self.confirmations(project).values()), {"unconfirmed"})
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [])

    def test_a_pass_publishes_no_fact_another_project_of_the_product_is_having_drafted_again(self):
        project = self.finished()
        other = self.project_of(project["product_id"])
        (fact,) = other["understanding"]["facts"]
        self.verify(other, fact_ids=[fact["id"]])
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [fact["statement"]])
        self.drafted_call(self.read_ideas(other), "understanding")
        self.pass_ad(project, self.version_of(project, "c1_1"))
        content = self.product_versions(project)[0][-1].content_json
        self.assertEqual((content["selling_points"], content["audience"]), ([FACTS[0]["statement"]], "United States"))


class PlainLineTests(unittest.TestCase):
    """The one line a card may show of a finding: the check's own first sentence, without internal names (plan D5)."""
    UNDERSTANDING = {"facts": [{"id": "f1"}, {"id": "two-pin"}], "inferences": [{"id": "i1"}],
                     "unsupported_claims": [{"id": "u1"}]}

    def line(self, rationale, understanding=UNDERSTANDING):
        return ideas_review.plain_line({"rationale": rationale}, understanding)

    def test_plain_line(self):
        for rationale, line in {
                "参考图是两孔插头，图里画成了三孔。请改。": "参考图是两孔插头，图里画成了三孔。",
                "真的是三孔！请改。": "真的是三孔！", "是三孔吗？看不清。": "是三孔吗？",
                "The plug has three pins. Make it two.": "The plug has three pins.",
                "Three pins! Make it two.": "Three pins!", "Is it round? Unclear.": "Is it round?",
                "The plug has three pins.": "The plug has three pins.",
                "  The plug has three pins.\nMake it two.": "The plug has three pins.",
                # Not an end: no white space follows.
                "It shows 2.4 GHz and v1.2 of the app. Remove it.": "It shows 2.4 GHz and v1.2 of the app.",
                "See acmecharge.example/app?x for it. Remove it.": "See acmecharge.example/app?x for it.",
                # No end mark at all: the whole of it, and a line break inside a sentence does not end it.
                "The plug has three pins": "The plug has three pins",
                "The plug has\nthree pins. Fix it.": "The plug has\nthree pins."}.items():
            self.assertEqual(self.line(rationale), line, rationale)

    def test_a_full_stop_inside_a_sentence_does_not_end_it(self):
        pins = "The image shows three pins vs. two in the reference."
        for rationale, line in {
                pins: pins, f"{pins} Draw two.": pins,
                # What follows starts with a lower-case letter or a digit, whatever the word before it is.
                "The plug. it has three pins. Fix it.": "The plug. it has three pins.",
                "The label reads Rev. 2 of it. Fix it.": "The label reads Rev. 2 of it.",
                "It... is not the same plug. Fix it.": "It... is not the same plug.",
                "Le mot est. \u00e9crit trop petit. Corrigez.": "Le mot est. \u00e9crit trop petit.",
                # Only a full stop: the other marks end a sentence whatever follows.
                "Three pins! two are right.": "Three pins!", "Three pins? 2 are right.": "Three pins?",
                "The plug is wrong. Draw two pins.": "The plug is wrong.", "The plug is wrong. (Draw two.)": "The plug is wrong.",
                "The plug is wrong. 请改。": "The plug is wrong."}.items():
            self.assertEqual(self.line(rationale), line, rationale)

    def test_a_common_abbreviation_does_not_end_a_sentence(self):
        for word in ("vs", "e.g", "i.e", "etc", "approx", "no", "fig", "inc", "ltd", "co", "mr", "mrs", "ms", "dr", "st"):
            for written in (word, word.upper(), word.capitalize()):
                line = f"It says {written}. Acme there."
                self.assertEqual(self.line(f"{line} Fix it."), line, written)
        # The whole word before it, not the end of a longer one; and one at the very end ends the line.
        for rationale, line in {"It shows the casino. Remove it.": "It shows the casino.",
                                "It is the 1st. Remove it.": "It is the 1st.",
                                "It shows pins, etc.": "It shows pins, etc.", "Etc. Acme. Fix it.": "Etc. Acme."}.items():
            self.assertEqual(self.line(rationale), line, rationale)

    def test_a_line_of_marks_alone_is_not_shown(self):
        for rationale in ("...", "。", "... The plug is wrong.", "。图里是三孔。", "! Fix it.", "— ? Fix it."):
            self.assertIsNone(self.line(rationale), rationale)
        self.assertEqual(self.line("...the plug is wrong. Fix it."), "...the plug is wrong.")

    def test_a_sentence_too_long_for_one_line_is_not_shown(self):
        self.assertEqual(self.line("图" * 119 + "。请改。"), "图" * 119 + "。")
        self.assertIsNone(self.line("图" * 120 + "。请改。"))
        self.assertIsNone(self.line("图" * 121))

    def test_nothing_to_say_is_no_line(self):
        for rationale in ("", "  \n ", None):
            self.assertIsNone(self.line(rationale), rationale)

    def test_internal_names_are_never_shown(self):
        for rationale in ("product_fidelity 没有通过。", "The fact_ids are empty.", "It fails intent_1.", "事实f1没有这样说。",
                          "没有事实支持（f1）。", "Only f1, not the copy.", "f1-f3 do not say so.", "two-pin does not say so.",
                          "It rests on i1.", "u1 has no source.", "Fact #3 does not say so.", "见 #3。"):
            self.assertIsNone(self.line(rationale), rationale)

    def test_words_that_only_look_like_internal_names_are_shown(self):
        # An id inside a longer word, an id these facts do not have, and a # before no number.
        for rationale in ("The f12 key is lit.", "Shown in pdf1 format.", "The label says f2.", "It shows #charging at home."):
            self.assertEqual(self.line(rationale), rationale)
        # Only the sentence shown counts.
        self.assertEqual(self.line("The plug is wrong. See product_fidelity and f1."), "The plug is wrong.")
        self.assertEqual(self.line("Only f1.", {}), "Only f1.")


class ReviewTests(ReviewFixtures):
    """``get_marketing_ideas_review``: what each card shows."""

    def test_the_card_of_an_ad_nobody_judged(self):
        project = self.checked_ads()
        ad = self.ads(project)["c1_1"]
        combination = self.combination(project, "c1_1")
        card = self.card(project, "c1_1")
        self.assertEqual({key: card[key] for key in card if key not in ("problems", "unsure")}, {
            "asset_version_id": ad["asset_version_id"], "pass_state": "none", "blocked_by": None,
            "headline": combination["headline"], "body_copy": combination["body_copy"],
            "copy_hash": service.digest({"headline": combination["headline"], "body_copy": combination["body_copy"]}),
            "check_id": ad["check"]["id"], "facts": [{**FACTS[0], "checked": False}],
            "exportable": False, "reasons": ad["reasons"]})

    def test_pass_states(self):
        project = self.checked_ads()
        old, rejected = self.version_of(project, "c2_1"), self.version_of(project, "c3_1")
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.old_command(project, old)
        self.old_command(project, rejected, "rejected")
        states = {cid: self.card(project, cid)["pass_state"] for cid in ("c1_1", "c1_2", "c2_1", "c3_1")}
        self.assertEqual(states, {"c1_1": "counts", "c1_2": "none", "c2_1": "confirm_again", "c3_1": "rejected"})
        # Not blocked: an old pass is confirmed, and a rejection taken back, by passing.
        self.assertEqual({cid: self.card(project, cid)["blocked_by"] for cid in states}, dict.fromkeys(states))

    def test_the_ads_come_as_the_ideas_list_them_with_the_same_status(self):
        project = self.checked_ads()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.old_command(project, self.version_of(project, "c2_1"), "rejected")
        listed, cards = self.read_ideas(project)["ads"], self.review(project)
        self.assertEqual(list(cards), [ad["asset_version_id"] for ad in listed])
        self.assertEqual([(card["exportable"], card["reasons"]) for card in cards.values()],
                         [(ad["status"] == "exportable", ad["reasons"]) for ad in listed])
        self.assertEqual([card["exportable"] for card in cards.values()].count(True), 1)
        self.assertIn("rejected", [reason["code"] for card in cards.values() for reason in card["reasons"]])

    def test_facts_back_to_unchecked_ask_to_confirm_again(self):
        project = self.checked_ads()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.assertEqual(self.card(project, "c1_1")["facts"], [{**FACTS[0], "checked": True}])
        self.execute(self.drafted_call(self.read_ideas(project), "understanding"))
        self.assertEqual(self.card(project, "c1_1")["blocked_by"], "needs_redo")  # until the ideas are drafted again
        self.execute(self.drafted_call(self.read_ideas(project), "ideas"))
        card = self.card(project, "c1_1")
        self.assertEqual((card["pass_state"], card["blocked_by"], [reason["code"] for reason in card["reasons"]], card["facts"]),
                         ("confirm_again", None, ["facts_unverified"], [{**FACTS[0], "checked": False}]))
        self.assertEqual(self.post_pass(project, card).status_code, 200)
        card = self.card(project, "c1_1")
        self.assertEqual((card["pass_state"], card["exportable"], card["facts"]), ("counts", True, [{**FACTS[0], "checked": True}]))

    def test_an_old_pass_already_verified_elsewhere_counts(self):
        project = self.checked_ads()
        self.old_command(project, self.version_of(project, "c1_1"))
        self.assertEqual(self.card(project, "c1_1")["pass_state"], "confirm_again")
        self.verify(project, fact_ids=["f1"], ads=["c1_1"])
        card = self.card(project, "c1_1")
        self.assertEqual((card["pass_state"], card["exportable"]), ("counts", True))

    def test_planning_blocks_only_a_pass_that_would_check_new_facts(self):
        project = self.finished()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        # c3's fact was changed after its image was made: making it again is the first thing to do.
        self.edit_facts(project, self.set_fact("f3", statement="The enclosure is rated IP55 for outdoor installation."))
        ids = ("c1_1", "c1_2", "c2_1", "c3_1")
        blocked = lambda: {cid: self.card(project, cid)["blocked_by"] for cid in ids}  # noqa: E731
        free = {"c1_1": None, "c1_2": None, "c2_1": None, "c3_1": "needs_redo"}
        self.assertEqual(blocked(), free)
        call = self.add(project, {"kind": "expression", "angle_id": "a1"})
        for state in ("queued", "running", "uncertain"):
            self.call_state(call, state)
            self.assertEqual(blocked(), {**free, "c2_1": "planning_in_progress"}, state)
        # The command agrees with the reading: what is not blocked passes, what is blocked is refused for that reason.
        refused = self.post_pass(project, self.card(project, "c2_1"))
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "planning_in_progress"))
        self.assertEqual(self.post_pass(project, self.card(project, "c1_2")).status_code, 200)
        self.call_state(call, "failed")
        self.assertEqual(blocked(), free)

    def test_problems_and_unsure_are_split(self):
        project = self.made("byok")
        self.start_checks(project, "byok")
        waiting = self.card(project, "c1_1")
        # A check without a result yet is not one a pass could stand on.
        self.assertEqual((waiting["blocked_by"], waiting["check_id"], waiting["problems"], waiting["unsure"]),
                         ("check_in_progress", None, [], []))
        project = self.checked_with(project, **{**DOUBTS, "facts_supported": {
            "status": "unknown", "fact_ids": [], "rationale": "The copy says more than f1 does. Shorten it."}})
        card, check = self.card(project, "c1_1"), self.ads(project)["c1_1"]["check"]
        self.assertEqual(card["check_id"], check["id"])
        self.assertEqual(card["problems"], [{"check_id": "product_fidelity", "gate_reason": None, "language": "en-US",
                                             "text": "The plug has three pins, the reference has two."}])
        self.assertEqual(sorted(card["unsure"], key=lambda finding: finding["check_id"]), [
            {"check_id": "copy_consistent", "gate_reason": "low_confidence", "language": "en-US",
             "text": "Matches the ad's claim, way of telling and copy."},
            {"check_id": "facts_supported", "gate_reason": None, "language": "en-US", "text": None}])
        self.assertIsNone(card["blocked_by"])
        with tenant_session(self.context) as session:  # the language is the check's own, whatever the ideas are drafted in
            call = session.get(MarketingAIQCRecord, check["id"])
            call.input_json = {**call.input_json, "strategy_language": "zh-CN"}
        card = self.card(project, "c1_1")
        self.assertEqual({finding["language"] for finding in (*card["problems"], *card["unsure"])}, {"zh-CN"})

    def test_a_check_that_failed_or_never_ran_shows_nothing(self):
        project = self.made("byok")
        self.assertEqual([self.card(project, "c1_1")[key] for key in ("blocked_by", "check_id", "problems", "unsure")],
                         ["check_missing", None, [], []])
        self.start_checks(project, "byok")
        self.run_checks(project, AsyncMock(return_value={"summary": "Everything passes", "findings": []}))
        self.assertEqual([self.card(project, "c1_1")[key] for key in ("blocked_by", "check_id", "problems", "unsure")],
                         ["check_failed", None, [], []])

    def test_a_fact_removed_since_the_check_is_still_not_named(self):
        project = self.made("byok")
        self.start_checks(project, "byok")
        project = self.checked_with(project, product_fidelity={"status": "fail", "rationale": "It is not the charger of f4."})
        self.edit_facts(project, lambda understanding: understanding["facts"].pop(3))
        self.assertEqual([finding["text"] for finding in self.card(project, "c1_1")["problems"]], [None])

    def test_the_facts_are_the_ads_own_as_they_read_now(self):
        def two_facts(inputs):
            drafted = claims(inputs)
            for expression in drafted["angles"][0]["expressions"]:
                expression["evidence_basis"] = {"fact_ids": ["f1", "f3", "f4"], "gap": ""}
            return drafted
        with patch("app.marketing.ideas.example", side_effect=two_facts):
            project = self.checked_ads()
        self.assertEqual(self.ads(project)["c1_1"]["cited_fact_ids"], ["f1", "f3", "f4"])
        self.verify(project, fact_ids=["f3"])
        changed = "The enclosure is rated IP55 for outdoor installation."
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            understanding = deepcopy(row.understanding_json)
            facts = {fact["id"]: fact for fact in understanding["facts"]}
            row.understanding_json = {**understanding, "facts": [{**facts["f3"], "statement": changed}, facts["f2"], facts["f1"]]}
        self.assertEqual(self.card(project, "c1_1")["facts"],
                         [{**FACTS[2], "statement": changed, "checked": True}, {**FACTS[0], "checked": False}])

    def test_uploaded_ads_show_the_copy_as_it_is_now(self):
        project = self.finished("byok")
        creative_id, asset_id = self.uploaded(project)
        self.place(project, creative_id, "c2_2")
        self.start_checks(project, "byok")
        self.checked_with(project)
        before = self.review(project)[asset_id]
        self.assertEqual(self.post_pass(project, before).status_code, 200)
        self.edit_copy(project, "c2_2", *PLAIN)
        now = self.review(project)[asset_id]
        self.assertEqual((now["headline"], now["body_copy"]), PLAIN)
        self.assertNotEqual((before["headline"], before["body_copy"]), PLAIN)
        self.assertEqual(now["copy_hash"], service.digest(dict(zip(("headline", "body_copy"), PLAIN))))
        self.assertEqual((now["pass_state"], now["blocked_by"], [reason["code"] for reason in now["reasons"]]),
                         ("confirm_again", None, ["pass_outdated"]))

    def test_the_switch_off_still_reads_and_nothing_is_written(self):
        project = self.checked_ads()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.old_command(project, self.version_of(project, "c1_1"), "rejected")
        before = self.recorded(project)
        with patch.object(config, "PASS_IS_CHECK_ENABLED", False), \
                patch.object(ideas_export, "statuses", wraps=ideas_export.statuses) as statuses, \
                patch.object(ideas_checks, "latest_by_asset", wraps=ideas_checks.latest_by_asset) as checks, \
                patch.object(ideas_qc, "current", wraps=ideas_qc.current) as marks:
            response = self.client.get(f"/api/v1/marketing/ideas/{project['id']}/review")
            # Once for all six ads, not once for each.
            self.assertEqual([mocked.call_count for mocked in (statuses, checks, marks)], [1, 1, 1])
            card = self.read_review(project, response)[self.version_of(project, "c1_1")]
        # With the switch off a rejection does not keep an ad in (§5.5), as today.
        self.assertEqual((card["pass_state"], card["exportable"], card["reasons"]), ("rejected", True, []))
        self.assertEqual(self.recorded(project), before)


class OrderedCheckTests(ReviewFixtures, AutoCheckFixtures):
    """What the readings say of an image whose check was ordered with it, before the Worker has admitted it (#381)."""

    def status_of(self, project, asset_version_id):
        """The ad's status and reasons, the same on the ideas page and on its card."""
        ad, card = self.by_version(project)[asset_version_id], self.review(project)[asset_version_id]
        self.assertEqual((card["reasons"], card["check_id"], ad["check"]), (ad["reasons"], None, None))
        return card["blocked_by"], self.reasons(ad)

    def test_an_expected_check_reads_as_in_progress(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.make_images()
        [image], to_confirm = self.out(run_id), ["facts_unverified", "appearance_unconfirmed"]
        self.assertEqual(self.status_of(project, image), ("check_in_progress", [*to_confirm, "check_in_progress"]))
        refused = self.post_pass(project, self.review(project)[image])
        self.assertEqual((refused.json()["code"], refused.json()["params"]["blocked_by"]), ("ad_not_passable", "check_in_progress"))
        with patch.dict("os.environ", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0.11"}):  # dearer than was agreed to
            self.admit()
        self.assertEqual((self.admissions(), self.checked(project)), (["succeeded"], []))
        self.assertEqual(self.status_of(project, image), ("check_missing", [*to_confirm, "check_missing"]))

    def test_only_the_image_whose_check_is_on_its_way_reads_so(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.make_images()
        draft = self.prepared(project, provider="openai", model=config.OPENAI_IMAGE_MODEL)["drafts"][1]["draft_id"]
        self.make(draft)  # confirmed without a check
        [unordered] = set(self.by_version(project)) - set(self.out(run_id))
        self.assertEqual([self.status_of(project, image)[0] for image in (*self.out(run_id), unordered)],
                         ["check_in_progress", "check_missing"])

    def test_what_is_on_its_way_is_asked_once_and_only_while_an_ad_has_no_check(self):
        project = self.paid_project()
        self.ordered(project, variants=2)
        self.make_images()

        def asked(reading):
            with patch.object(auto_checks, "expected", wraps=auto_checks.expected) as expected:
                response = self.client.get(f"/api/v1/marketing/ideas/{project['id']}{reading}")
            self.assertEqual((response.status_code, len(response.json()["ads"])), (200, 2), response.text)
            return expected.call_count
        self.assertEqual([asked(reading) for reading in ("", "/review")], [1, 1])
        self.drain()
        self.assertEqual({ad["check"]["state"] for ad in self.read_ideas(project)["ads"]}, {"succeeded"})
        self.assertEqual([asked(reading) for reading in ("", "/review")], [0, 0])


class OneCheckPriceTests(ReviewFixtures, AutoCheckFixtures):
    """``IdeasReview.check``: what the button of an ad the user has to check says (#381)."""

    def price(self, project):
        response = self.client.get(f"/api/v1/marketing/ideas/{project['id']}/review")
        self.read_review(project, response)
        return response.json()["check"]

    def unavailable(self, project, reason):
        self.assertEqual(self.price(project), {"available": False, "unavailable_reason": reason, "maximum_cost": "0"})

    def test_the_price_is_the_one_the_quote_of_an_ad_gives(self):
        project = self.paid_project()
        before = self.written()
        self.assertEqual(self.price(project), {"available": True, "unavailable_reason": None, "maximum_cost": "0.10"})
        self.assertEqual(self.written(), before)
        self.make(self.prepared(project, provider="openai", model=config.OPENAI_IMAGE_MODEL)["drafts"][0]["draft_id"])
        [image] = self.by_version(project)
        self.assertEqual(self.checks_quote(project, "byok", asset_version_id=image)["maximum_cost"],
                         self.price(project)["maximum_cost"])

    def test_why_no_check_can_be_started(self):
        project = self.paid_project()
        for name, limits in (("the day", {"rolling_24h_limit": Decimal("0.05")}), ("one call", {"per_operation_limit": Decimal("0.05")})):
            with self.subTest(name):
                self.limits(**limits)
                self.unavailable(project, "budget_exceeded")
                self.limits(**{limit: Decimal("5") for limit in limits})
        with self.subTest("settings"), patch.dict("os.environ", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0"}):
            self.unavailable(project, "qc_not_configured")
        with self.subTest("key"):
            self.revoke()
            self.unavailable(project, "credential_required")

    def test_a_workspace_that_pays_for_nothing_still_reads(self):
        project = self.paid_project()
        with platform_session() as session:
            session.get(WorkspaceRecord, self.context.workspace_id).lifecycle = "suspended"
        self.unavailable(project, "generation_not_entitled")
        self.context = self._make_context()  # no key, no limits, nothing it is entitled to
        self.unavailable(self.with_ideas(), "credential_required")

    def test_the_price_is_read_once_however_many_ads_there_are(self):
        project = self.checked_ads()
        with patch.object(ai_qc, "mode_capability", wraps=ai_qc.mode_capability) as capability:
            self.assertEqual(len(self.review(project)), 6)
        self.assertEqual(capability.call_count, 1)


class PassOverHttpTests(ReviewFixtures):
    """``pass_marketing_ad``: the pass as the page sends it."""

    def test_a_pass_answers_with_the_review(self):
        project = self.checked_ads()
        ad = self.card(project, "c1_1")
        cards = self.read_review(project, self.post_pass(project, ad))
        self.assertEqual(cards, self.review(project))
        self.assertEqual(self.read_ideas(project)["revision"], project["revision"] + 1)
        card = cards[ad["asset_version_id"]]
        self.assertEqual((card["pass_state"], card["exportable"], card["reasons"]), ("counts", True, []))
        stored, = self.marks(project)
        self.assertEqual((stored.decision, stored.covers_json), ("passed", {key: ad[key] for key in ("copy_hash", "check_id")}))

    def test_the_same_key_records_once_and_answers_with_the_ads_as_they_are(self):
        project, key = self.checked_ads(), uuid4().hex
        ad = self.card(project, "c1_1")
        self.assertEqual(self.post_pass(project, ad, key).status_code, 200)
        self.old_command(project, ad["asset_version_id"], "rejected")
        before = self.recorded(project)
        card = self.read_review(project, self.post_pass(project, ad, key))[ad["asset_version_id"]]
        self.assertEqual(card["pass_state"], "rejected")
        self.assertEqual(self.recorded(project), before)
        self.assertEqual([mark.decision for mark in self.marks(project)], ["passed", "rejected"])

    def test_a_key_is_bound_to_what_was_passed(self):
        project, key = self.checked_ads(), uuid4().hex
        ad = self.card(project, "c1_1")
        self.assertEqual(self.post_pass(project, ad, key).status_code, 200)
        before = self.recorded(project)
        reused = self.post_pass(project, ad, key, check_id="aiqc_other")
        self.assertEqual((reused.status_code, reused.json()["code"]), (409, "idempotency_key_reused"))
        self.assertEqual(self.recorded(project), before)

    def test_a_pass_without_the_notice_is_invalid(self):
        project = self.checked_ads()
        ad, before = self.card(project, "c1_1"), self.recorded(project)
        for changes in ({"notice": None}, {"notice": "quality_only"}, {"copy_hash": None}, {"copy_hash": ad["copy_hash"][:-1]},
                        {"copy_hash": ad["copy_hash"] + "0"}, {"check_id": None}, {"check_id": ""}, {"check_id": "c" * 65},
                        {"decision": "passed"}):
            self.assertEqual(self.post_pass(project, ad, **changes).status_code, 422, changes)
        self.assertEqual(self.recorded(project), before)

    def test_a_refusal_says_what_is_in_the_way(self):
        project = self.made()
        ad, before = self.card(project, "c1_1"), self.recorded(project)
        refused = self.post_pass(project, ad)
        self.assertEqual((refused.status_code, refused.json()["code"], refused.json()["params"]),
                         (409, "ad_not_passable", {"asset_version_id": ad["asset_version_id"], "blocked_by": "check_missing"}))
        self.assertEqual(self.recorded(project), before)

    def test_another_workspace_reads_nothing_and_passes_nothing(self):
        project = self.checked_ads()
        ad, before, mine = self.card(project, "c1_1"), self.recorded(project), self.context
        self.context = self._make_context()
        for response in (self.client.get(f"/api/v1/marketing/ideas/{project['id']}/review"), self.post_pass(project, ad)):
            self.assertEqual((response.status_code, response.json()["code"]), (404, "marketing_project_not_found"))
        with tenant_session(self.context) as session:
            for model in (MarketingAdQcMarkRecord, MarketingIdeasExportRecord, AuditEventRecord):
                self.assertEqual(session.scalar(select(func.count()).select_from(model).where(
                    model.workspace_id == self.context.workspace_id)), 0)
        self.context = mine
        self.assertEqual(self.recorded(project), before)

    def test_an_identity_that_is_not_a_member_cannot_pass(self):
        project = self.checked_ads()
        ad, before, mine = self.card(project, "c1_1"), self.recorded(project), self.context
        # A system identity in the right Workspace, also where every other answer would be a refusal: the role is asked first.
        self.context = system_context(mine.workspace_id, initiator_id="worker_only")
        for card, on in ((ad, True), ({**ad, "copy_hash": "0" * 64}, True), (ad, False)):
            with patch.object(config, "PASS_IS_CHECK_ENABLED", on):
                refused = self.post_pass(project, card)
            self.assertEqual((refused.status_code, refused.json()["code"]), (403, "pass_forbidden"))
        self.context = mine
        self.assertEqual(self.recorded(project), before)
        for role in ("owner", "member"):
            self.context = replace(mine, role=role)
            self.assertEqual(self.post_pass(project, self.card(project, "c1_1" if role == "owner" else "c2_1")).status_code, 200)

    def test_a_caller_without_an_identity_or_a_current_authorization_is_refused(self):
        project = self.checked_ads()
        ad, before = self.card(project, "c1_1"), self.recorded(project)
        app.dependency_overrides.pop(request_tenant_context)
        try:
            with patch.object(config, "LOCAL_IDENTITY_ENABLED", False):
                responses = (self.client.get(f"/api/v1/marketing/ideas/{project['id']}/review"), self.post_pass(project, ad))
        finally:
            app.dependency_overrides[request_tenant_context] = lambda: self.context
        for response in responses:
            self.assertEqual((response.status_code, response.json()["code"]), (401, "delegated_identity_required"))
        lookup = ideas.get_ideas_project

        def revoked_after_admission(session, ctx, project_id):
            # The control plane changes who may act in this workspace while the pass is in flight.
            session.get(WorkspaceRecord, ctx.workspace_id).authorization_epoch += 1
            return lookup(session, ctx, project_id)
        with patch.object(ideas, "get_ideas_project", revoked_after_admission):
            refused = self.post_pass(project, ad)
        self.assertEqual((refused.status_code, refused.json()["code"]), (403, "workspace_inactive"))
        self.assertEqual(self.recorded(project), before)
