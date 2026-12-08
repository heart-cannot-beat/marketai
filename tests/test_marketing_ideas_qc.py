"""Ad QC marks (#315, ADR 0020): the user's pass / reject decisions on ads-first ads, append-only."""
from types import SimpleNamespace
from unittest import mock
from uuid import uuid4

from sqlalchemy import select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import (AssetVersionRecord, AuditEventRecord, GenerationRunRecord, new_id,
                                            utcnow)
from app.generation.models import GenerationRecipeSnapshotRecord, RunItemRecord
from app.marketing import ideas, ideas_qc, service
from app.marketing.models import MarketingAdQcMarkRecord
from tests.test_marketing_ideas import MarketingIdeasFixtures


class IdeasQcFixtures(MarketingIdeasFixtures):
    def make(self, ctx=None, product_id=None):
        ctx = ctx or self.context
        with tenant_session(ctx) as session:
            row = ideas.create_ideas_project(session, ctx, product_id=product_id or self.product(ctx),
                                             source_text="Schedule charging from the Acme Charge app.",
                                             market="United States", ad_language="en-US")
            return row.id

    def ideas_create(self, **overrides):
        body = {"product_id": self.product(), "source_text": "Schedule charging from the Acme Charge app.",
                "market": "United States", "ad_language": "en-US", **overrides}
        return self.client.post("/api/v1/marketing/ideas", json=body, headers={"Idempotency-Key": uuid4().hex})


class AdQcMarkTableTests(IdeasQcFixtures):
    def test_marks_are_appended_not_overwritten(self):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            for decision in ("passed", "rejected", "passed"):
                session.add(MarketingAdQcMarkRecord(id=new_id("mqc"), workspace_id=self.context.workspace_id,
                    project_id=project_id, asset_version_id=ad, decision=decision,
                    reasons_json=[] if decision == "passed" else ["product_wrong"], note="", actor_id="u1",
                    created_at=utcnow()))
            session.flush()
            rows = session.scalars(select(MarketingAdQcMarkRecord).where(
                MarketingAdQcMarkRecord.project_id == project_id)).all()
            self.assertEqual(len(rows), 3)


DRAFT = {"status": "draft", "reasons": []}


class IdeasQcServiceTests(IdeasQcFixtures):
    # A planted ad has no ideas document to be read against, so its derived status is needs_redo: tests that
    # pass an ad patch the status the way the redo test does.
    @mock.patch("app.marketing.ideas_export.ad_status", return_value=DRAFT)
    def test_an_ad_starts_unchecked_and_the_latest_mark_wins(self, _status):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            self.assertEqual(ideas_qc.qc_dict(session, self.context, row)["ads"][0]["state"], "unchecked")
            ideas_qc.record(session, self.context, row, ad, "rejected", ["product_wrong", "other"], "The plug is wrong.")
            ideas_qc.record(session, self.context, row, ad, "passed", [], "")
            shown = ideas_qc.qc_dict(session, self.context, row)
            self.assertEqual((shown["ads"][0]["state"], shown["passed_count"], shown["unchecked_count"]), ("passed", 1, 0))
            events = session.scalars(select(AuditEventRecord).where(
                AuditEventRecord.event_type == "marketing.ad_qc_recorded",
                AuditEventRecord.resource_id == project_id)).all()
            self.assertEqual([e.details_json["decision"] for e in events], ["rejected", "passed"])

    def test_a_rejection_needs_a_reason_and_other_needs_a_note(self):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            for reasons, note, expected in (([], "", "qc_reasons_required"), (["other"], "  ", "qc_note_required"),
                                            (["made_up"], "", "qc_reason_unknown")):
                with self.assertRaises(service.MarketingError) as caught:
                    ideas_qc.record(session, self.context, row, ad, "rejected", reasons, note)
                self.assertEqual((caught.exception.code, caught.exception.status), (expected, 422))
            self.assertEqual(ideas_qc.current(session, self.context, row), {})

    def test_an_ad_of_another_project_is_not_found(self):
        project_id = self.make()
        elsewhere = self.plant_ad(self.make())
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            for asset_version_id in ("av_missing", elsewhere):
                with self.assertRaises(service.MarketingError) as caught:
                    ideas_qc.record(session, self.context, row, asset_version_id, "passed", [], "")
                self.assertEqual((caught.exception.code, caught.exception.status), ("ad_not_found", 404))

    def test_an_ad_that_needs_redo_cannot_pass(self):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            with mock.patch("app.marketing.ideas_export.ad_status", return_value={"status": "needs_redo", "reasons": []}):
                with self.assertRaises(service.MarketingError) as caught:
                    ideas_qc.record(session, self.context, row, ad, "passed", [], "")
                self.assertEqual((caught.exception.code, caught.exception.status), ("ad_needs_redo", 409))
                ideas_qc.record(session, self.context, row, ad, "rejected", ["unusable"], "")
            self.assertEqual(ideas_qc.qc_dict(session, self.context, row)["ads"][0]["state"], "rejected")

    def test_passed_ads_are_current_passes_only(self):
        project_id = self.make()
        first, unchecked, flipped, again = (self.plant_ad(project_id, f"c{n}") for n in range(4))
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            for ad, decision in ((first, "passed"), (flipped, "passed"), (flipped, "rejected"),
                                 (again, "rejected"), (again, "passed")):
                session.add(MarketingAdQcMarkRecord(id=new_id("mqc"), workspace_id=self.context.workspace_id,
                    project_id=project_id, asset_version_id=ad, decision=decision,
                    reasons_json=[] if decision == "passed" else ["text_wrong"], note="", actor_id="u1",
                    created_at=utcnow()))
                session.flush()
            self.assertEqual([version.id for version, _ in ideas_qc.passed_ads(session, self.context, row)],
                             [first, again])
            shown = ideas_qc.qc_dict(session, self.context, row)
            self.assertEqual((shown["passed_count"], shown["rejected_count"], shown["unchecked_count"],
                              shown["passed_claim_count"]), (2, 1, 1, 1))
            self.assertNotIn(unchecked, [version.id for version, _ in ideas_qc.passed_ads(session, self.context, row)])

    @mock.patch("app.marketing.ideas_export.ad_status", return_value=DRAFT)
    def test_another_workspace_cannot_read_or_mark(self, _status):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            ideas_qc.record(session, self.context, row, ad, "passed", [], "")
        other = self._make_context()
        with tenant_session(other) as session:
            with self.assertRaises(service.MarketingError) as caught:
                ideas.get_ideas_project(session, other, project_id)
            self.assertEqual((caught.exception.code, caught.exception.status), ("marketing_project_not_found", 404))
            # SQLite has no RLS: the service's own workspace filter is what keeps the record from this workspace.
            self.assertEqual(ideas_qc.current(session, other, SimpleNamespace(id=project_id)), {})
            self.assertEqual(session.scalars(select(MarketingAdQcMarkRecord).where(
                MarketingAdQcMarkRecord.workspace_id == other.workspace_id)).all(), [])

    def test_another_workspace_cannot_change_a_mark(self):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            ideas_qc.record(session, self.context, row, ad, "rejected", ["unusable"], "")
        other = self._make_context()
        with tenant_session(other) as session:
            for decision, reasons in (("passed", []), ("rejected", ["unusable"])):
                with self.assertRaises(service.MarketingError) as caught:
                    ideas_qc.record(session, other, SimpleNamespace(id=project_id), ad, decision, reasons, "")
                self.assertEqual((caught.exception.code, caught.exception.status), ("ad_not_found", 404))
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            self.assertEqual(ideas_qc.qc_dict(session, self.context, row)["ads"][0]["state"], "rejected")
            self.assertEqual(len(session.scalars(select(MarketingAdQcMarkRecord).where(
                MarketingAdQcMarkRecord.project_id == project_id)).all()), 1)

    def test_a_note_is_at_most_500_characters(self):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            with self.assertRaises(service.MarketingError) as caught:
                ideas_qc.record(session, self.context, row, ad, "rejected", ["other"], "x" * 501)
            self.assertEqual((caught.exception.code, caught.exception.status), ("qc_note_too_long", 422))
            self.assertEqual(ideas_qc.current(session, self.context, row), {})
            mark = ideas_qc.record(session, self.context, row, ad, "rejected", ["other"], "x" * 500)
            self.assertEqual(len(mark.note), 500)

    def _set_angle(self, asset_version_id, angle_id):
        with tenant_session(self.context) as session:
            recipe = session.scalar(select(GenerationRecipeSnapshotRecord)
                .join(GenerationRunRecord, GenerationRunRecord.recipe_snapshot_id == GenerationRecipeSnapshotRecord.id)
                .join(RunItemRecord, RunItemRecord.generation_run_id == GenerationRunRecord.id)
                .join(AssetVersionRecord, AssetVersionRecord.producing_run_item_id == RunItemRecord.id)
                .where(AssetVersionRecord.id == asset_version_id))
            canonical = {**recipe.canonical_json}
            selection = {**canonical["selection"]}
            intent = {**selection["marketing_intent"]}
            intent["combination"] = {**intent["combination"], "angle_id": angle_id}
            recipe.canonical_json = {**canonical, "selection": {**selection, "marketing_intent": intent}}

    def test_passed_claim_count_counts_claims_not_ads(self):
        project_id = self.make()
        a1, a2, b1, c1 = (self.plant_ad(project_id, f"c{n}") for n in range(4))
        for ad, angle in ((a1, "a1"), (a2, "a1"), (b1, "a2"), (c1, "a3")):
            self._set_angle(ad, angle)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            for ad in (a1, a2, b1):
                session.add(MarketingAdQcMarkRecord(id=new_id("mqc"), workspace_id=self.context.workspace_id,
                    project_id=project_id, asset_version_id=ad, decision="passed", reasons_json=[], note="",
                    actor_id="u1", created_at=utcnow()))
                session.flush()
            shown = ideas_qc.qc_dict(session, self.context, row)
            # Three passed ads over two claims; the third claim has no passed ad.
            self.assertEqual((shown["passed_count"], shown["passed_claim_count"]), (3, 2))
