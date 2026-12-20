"""A pass is the check (#380; ``docs/superpowers/specs/2026-12-18-pass-is-check-design.md`` §5.2, §5.3, §5.5, §5.7).

One ``ideas_review.pass_ad`` records both the user's QC decision and the verification that makes the ad exportable.
The ads come from a real first batch on the fictional Acme Charge Home page of ``test_marketing_ideas_export``: claim 1
cites f1 (ads c1_1, c1_2), claim 2 cites f2, claim 3 cites f3 through an inference. Checks answer from a fake vision
model, drafting from the Controlled Mock planner. No paid call is made.

Every refusal is caught inside its own session, which is then committed: what a refused pass left behind would stay.
"""
import unittest
from types import SimpleNamespace
from typing import get_args
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from sqlalchemy import func, select

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, AuditEventRecord
from app.generation.models import RunItemRecord
from app.library import service as library
from app.marketing import ideas, ideas_checks, ideas_export, ideas_qc, ideas_review, service
from app.marketing.ai_qc_models import MarketingAIQCRecord
from app.marketing.ideas_contracts import AdReasonCode
from app.marketing.models import (MarketingAdQcMarkRecord, MarketingIdeasExportRecord, MarketingProjectRecord,
                                  MarketingRevisionRecord)
from tests.test_marketing_first_batch import check_report
from tests.test_marketing_ideas_copy import PLAIN, CopyCommands
from tests.test_marketing_ideas_export import FACTS
from tests.test_marketing_ideas_photos import PhotoFixtures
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
                         {"facts_unverified", "appearance_unconfirmed", "findings_open", "pass_outdated"})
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

    def test_an_old_pass_verified_before_download_already_counts(self):
        project = self.checked_ads()
        asset_id = self.version_of(project, "c1_1")
        self.old_command(project, asset_id)
        self.verify(project, fact_ids=["f1"], ads=["c1_1"])
        self.assertEqual(self.state_of(project, asset_id), ("exportable", []))
        before = self.recorded(project)
        self.assertIsNone(self.pass_ad(project, asset_id).covers_json)
        self.assertEqual(self.recorded(project), before)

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


class PassWhileDraftingTests(ReviewFixtures):
    def test_passing_while_ideas_are_being_drafted(self):
        project = self.finished()
        first, same_fact, new_fact = (self.version_of(project, cid) for cid in ("c1_1", "c1_2", "c2_1"))
        self.pass_ad(project, first)
        call = self.add(project, {"kind": "expression", "angle_id": "a1"})
        drafting = self.read_ideas(project)
        self.assertEqual((drafting["latest_call"]["id"], drafting["latest_call"]["state"]), (call["id"], "queued"))

        # Nothing new to check: the pass goes through and the project stays at the revision the draft was asked for.
        self.pass_ad(project, same_fact)
        self.assertEqual(self.state_of(project, same_fact), ("exportable", []))
        self.assertEqual(self.read_ideas(project)["revision"], drafting["revision"])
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

    def test_a_pass_never_publishes_facts_about_to_come_back_unchecked(self):
        # Asking for a new understanding takes this project's facts out of the product's version (#198); a pass given
        # while it is being drafted checks nothing new, and does not put them back.
        project = self.finished()
        self.pass_ad(project, self.version_of(project, "c1_1"))
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [FACTS[0]["statement"]])
        call = self.drafted_call(self.read_ideas(project), "understanding")
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [])
        self.pass_ad(project, self.version_of(project, "c1_2"))
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [])
        self.execute(call)
        self.assertEqual(set(self.confirmations(project).values()), {"unconfirmed"})
        self.assertEqual(self.product_versions(project)[0][-1].content_json["selling_points"], [])
