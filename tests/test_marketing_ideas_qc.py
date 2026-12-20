"""Ad QC marks (#315, ADR 0020): the user's pass / reject decisions on ads-first ads, append-only."""
import importlib.util
from types import SimpleNamespace
from unittest import mock
from uuid import uuid4

from sqlalchemy import select, text

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import (AssetVersionRecord, AuditEventRecord, DownloadIntentRecord,
                                            GenerationRunRecord, new_id, utcnow)
from app.generation.models import GenerationRecipeSnapshotRecord, RunItemRecord
from app.marketing import ideas, ideas_qc, service
from app.marketing.models import MarketingAdQcMarkRecord
from tests import test_marketing_ideas_export as export_tests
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

    @mock.patch("app.marketing.ideas_export.ad_status", return_value=DRAFT)
    def test_a_mark_made_by_the_old_command_covers_nothing(self, _status):
        # #380: ``covers_json`` is what a pass saw when it was given; the old command records none (SQL NULL).
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            mark = ideas_qc.record(session, self.context, row, ad, "passed", [], "")
            session.flush()
            self.assertIsNone(mark.covers_json)
            self.assertEqual(session.execute(text("SELECT COUNT(*) FROM marketing_ad_qc_marks "
                                                  "WHERE id = :id AND covers_json IS NULL"), {"id": mark.id}).scalar(), 1)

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

    def test_a_passed_ad_without_an_angle_id_adds_no_claim(self):
        project_id = self.make()
        with_angle, blank = (self.plant_ad(project_id, f"c{n}") for n in range(2))
        self._set_angle(with_angle, "a1")
        self._set_angle(blank, "")
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project_id)
            for ad in (with_angle, blank):
                session.add(MarketingAdQcMarkRecord(id=new_id("mqc"), workspace_id=self.context.workspace_id,
                    project_id=project_id, asset_version_id=ad, decision="passed", reasons_json=[], note="",
                    actor_id="u1", created_at=utcnow()))
                session.flush()
            shown = ideas_qc.qc_dict(session, self.context, row)
            self.assertEqual((shown["passed_count"], shown["passed_claim_count"]), (2, 1))


class IdeasQcApiTests(IdeasQcFixtures):
    def qc(self, project_id, ad, decision, reasons=(), note="", key=None):
        return self.client.post(f"/api/v1/marketing/ideas/{project_id}/ads/{ad}/qc",
            json={"decision": decision, "reasons": list(reasons), "note": note},
            headers={"Idempotency-Key": key or uuid4().hex})

    def test_marking_returns_the_qc_list(self):
        body = self.ideas_create().json()
        ad = self.plant_ad(body["id"])
        marked = self.qc(body["id"], ad, "rejected", ["text_wrong"])
        self.assertEqual(marked.status_code, 200, marked.text)
        self.assertEqual([(a["asset_version_id"], a["state"], a["reasons"]) for a in marked.json()["ads"]],
                         [(ad, "rejected", ["text_wrong"])])
        self.assertIn("ETag", marked.headers)
        self.assertNotIn("Location", marked.headers)
        read = self.client.get(f"/api/v1/marketing/ideas/{body['id']}/qc")
        self.assertEqual(read.json()["rejected_count"], 1)
        self.assertIn("ETag", read.headers)
        self.assertNotIn("Location", read.headers)

    TOP_KEYS = {"ad_language", "ads", "audience_confirmed", "first_batch", "id", "ideas", "image_edits", "latest_call",
                "logos", "market", "pending", "photos", "product_id", "revision", "state", "understanding"}
    AD_KEYS = {"angle_id", "appearance_confirmed", "asset_version_id", "check", "cited_fact_ids", "combination_id",
               "created_at", "expression_id", "kept", "origin", "photo_ids", "reasons", "source_asset_version_id",
               "status", "used_product_photo"}

    def test_the_ideas_response_is_unchanged(self):
        body = self.ideas_create().json()
        ad = self.plant_ad(body["id"])
        path = f"/api/v1/marketing/ideas/{body['id']}"
        before = self.client.get(path).json()
        self.assertEqual(set(before), self.TOP_KEYS)
        self.assertEqual(set(before["ads"][0]), self.AD_KEYS)
        self.assertEqual(self.qc(body["id"], ad, "rejected", ["unusable"]).status_code, 200)
        after = self.client.get(path).json()
        self.assertEqual(set(after), self.TOP_KEYS)
        self.assertEqual(set(after["ads"][0]), self.AD_KEYS)
        self.assertEqual(after, before)

    def test_a_rejection_without_a_reason_is_refused_with_its_code(self):
        body = self.ideas_create().json()
        ad = self.plant_ad(body["id"])
        refused = self.qc(body["id"], ad, "rejected")
        self.assertEqual((refused.status_code, refused.json()["code"]), (422, "qc_reasons_required"))

    @mock.patch("app.marketing.ideas_export.ad_status", return_value=DRAFT)
    def test_replaying_an_old_mark_does_not_undo_a_later_one(self, _status):
        body = self.ideas_create().json()
        ad = self.plant_ad(body["id"])
        first = uuid4().hex
        self.assertEqual(self.qc(body["id"], ad, "passed", key=first).status_code, 200)
        self.assertEqual(self.qc(body["id"], ad, "rejected", ["unusable"]).status_code, 200)
        replayed = self.qc(body["id"], ad, "passed", key=first)
        self.assertEqual(replayed.status_code, 200, replayed.text)
        self.assertEqual([a["state"] for a in replayed.json()["ads"]], ["rejected"])
        with tenant_session(self.context) as session:
            events = session.scalars(select(AuditEventRecord).where(
                AuditEventRecord.event_type == "marketing.ad_qc_recorded",
                AuditEventRecord.resource_id == body["id"])).all()
            self.assertEqual(len(events), 2)

    def test_another_workspace_cannot_read_or_mark(self):
        body = self.ideas_create().json()
        ad = self.plant_ad(body["id"])
        mine = self.context
        self.context = self._make_context()
        read = self.client.get(f"/api/v1/marketing/ideas/{body['id']}/qc")
        self.assertEqual((read.status_code, read.json()["code"]), (404, "marketing_project_not_found"))
        refused = self.qc(body["id"], ad, "rejected", ["unusable"])
        self.assertEqual((refused.status_code, refused.json()["code"]), (404, "marketing_project_not_found"))
        self.context = mine
        with tenant_session(self.context) as session:
            self.assertEqual(session.scalars(select(MarketingAdQcMarkRecord).where(
                MarketingAdQcMarkRecord.project_id == body["id"])).all(), [])


class IdeasQcRealStatusTests(export_tests.IdeasExportFixtures):
    """The pass gate against the real derived status, not a patched one."""

    def test_a_checked_ad_passes_and_then_cannot_once_its_facts_change(self):
        project = self.checked_ads()
        ad = self.ads(project)["c1_1"]
        self.assertEqual(ad["status"], "draft")
        path = f"/api/v1/marketing/ideas/{project['id']}/ads/{ad['asset_version_id']}/qc"

        def mark(decision, reasons=()):
            return self.client.post(path, json={"decision": decision, "reasons": list(reasons), "note": ""},
                                    headers={"Idempotency-Key": uuid4().hex})

        passed = mark("passed")
        self.assertEqual(passed.status_code, 200, passed.text)
        self.assertEqual({a["asset_version_id"]: a["state"] for a in passed.json()["ads"]}[ad["asset_version_id"]],
                         "passed")
        self.edit_facts(project, self.set_fact("f1", statement="Charging can be scheduled for cheaper night hours from the Acme Charge app."))
        self.assertEqual(self.ads(project)["c1_1"]["status"], "needs_redo")
        refused = mark("passed")
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "ad_needs_redo"))
        rejected = mark("rejected", ["unusable"])
        self.assertEqual(rejected.status_code, 200, rejected.text)


class LadderDownloadTests(export_tests.IdeasExportFixtures):
    """With the test ladder on, only ads whose current QC state is passed are downloaded (#340, design §8 item 2).
    The switch is ``MARKETAI_TEST_LADDER`` on the API, set from the same build.env value as the web's."""

    def mark(self, project, combination_id, decision, reasons=()):
        asset_id = self.ads(project)[combination_id]["asset_version_id"]
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{asset_id}/qc",
                                    json={"decision": decision, "reasons": list(reasons), "note": ""},
                                    headers={"Idempotency-Key": uuid4().hex})
        self.assertEqual(response.status_code, 200, response.text)
        return asset_id

    def exportable(self):
        project = self.checked_ads()
        self.verify_everything(project)
        return self.read_ideas(project)

    @mock.patch.object(config, "TEST_LADDER_ENABLED", True)
    def test_only_passed_ads_are_downloaded_and_the_refusal_names_the_others(self):
        project = self.exportable()
        self.mark(project, "c1_1", "passed")
        rejected = self.mark(project, "c1_2", "rejected", ["unusable"])
        unchecked = self.ads(project)["c2_1"]["asset_version_id"]
        refused = self.download(project, ["c1_1", "c1_2", "c2_1"], expect=409)
        self.assertEqual(refused["code"], "ads_not_passed")
        self.assertEqual(refused["params"]["asset_version_ids"], [rejected, unchecked])
        self.assertEqual(self.records(project, "download"), [])
        self.assertEqual(self.count(DownloadIntentRecord), 0)
        downloaded = self.download(project, ["c1_1"])
        self.assertEqual(len(downloaded["downloads"]), 1)
        self.assertEqual(len(self.records(project, "download")), 1)

    @mock.patch.object(config, "TEST_LADDER_ENABLED", True)
    def test_a_pass_taken_back_refuses_the_same_download_key_even_then(self):
        project = self.exportable()
        self.mark(project, "c1_1", "passed")
        key = new_id("key")
        first = self.download(project, ["c1_1"], key=key)
        self.assertEqual(self.download(project, ["c1_1"], key=key)["id"], first["id"])
        self.mark(project, "c1_1", "rejected", ["product_wrong"])
        refused = self.download(project, ["c1_1"], expect=409, key=key)
        self.assertEqual(refused["code"], "ads_not_passed")

    @mock.patch.object(config, "TEST_LADDER_ENABLED", True)
    def test_a_passed_ad_must_still_be_exportable(self):
        project = self.checked_ads()
        self.mark(project, "c1_1", "passed")
        refused = self.download(project, ["c1_1"], expect=409)
        self.assertEqual(refused["code"], "ads_not_exportable")

    @mock.patch.object(config, "TEST_LADDER_ENABLED", True)
    def test_an_ad_of_other_ideas_is_still_not_found(self):
        project = self.exportable()
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/download-intent", headers=self.headers(),
                                    json={"asset_version_ids": ["av_other"]})
        self.assertEqual((response.status_code, response.json()["code"]), (404, "ad_not_found"))

    @mock.patch.object(config, "TEST_LADDER_ENABLED", True)
    def test_another_workspace_cannot_download_a_passed_ad(self):
        # A mark of another workspace on this project cannot even be written (the (workspace, project) key).
        project = self.exportable()
        asset_id = self.mark(project, "c1_1", "passed")
        self.context = self._make_context()
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/download-intent", headers=self.headers(),
                                    json={"asset_version_ids": [asset_id]})
        self.assertEqual((response.status_code, response.json()["code"]), (404, "marketing_project_not_found"))
        self.assertEqual(self.count(DownloadIntentRecord), 0)

    @mock.patch.object(config, "TEST_LADDER_ENABLED", False)
    def test_with_the_ladder_off_downloads_do_not_look_at_qc(self):
        project = self.exportable()
        self.mark(project, "c1_1", "rejected", ["unusable"])
        downloaded = self.download(project, ["c1_1", "c1_2"])
        self.assertEqual(len(downloaded["downloads"]), 2)

    def test_pass_is_check_needs_the_ladder_too(self):
        # #380: the new switch counts only together with the ladder's.
        for ladder, own, expected in (("true", "true", True), ("true", "", False), ("", "true", False),
                                      ("'true'", "'true'", True)):
            with mock.patch.dict("os.environ", {"MARKETAI_TEST_LADDER": ladder, "MARKETAI_PASS_IS_CHECK": own}):
                self.assertIs(config.ladder_switch_on() and config.pass_is_check_switch_on(), expected)

    def test_the_switch_the_app_reads_is_on_only_with_both(self):
        # The value itself, as an API process starting with this environment has it: the module is loaded under another
        # name, so ``app.config`` of this process stays as it is.
        spec = importlib.util.spec_from_file_location("config_of_a_new_process", config.__file__)
        for ladder, own, expected in (("true", "true", True), ("'true'", "'true'", True), ("true", "", False),
                                      ("", "true", False), ("false", "true", False), ("true", "false", False), ("", "", False)):
            with mock.patch.dict("os.environ", {"MARKETAI_TEST_LADDER": ladder, "MARKETAI_PASS_IS_CHECK": own}):
                started = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(started)
            self.assertIs(started.PASS_IS_CHECK_ENABLED, expected, (ladder, own))
            self.assertIs(started.TEST_LADDER_ENABLED, ladder.strip("'") == "true", (ladder, own))

    def test_the_switch_reads_the_api_environment(self):
        # build.env writes the web's value quoted ('true'); the API is given the same value.
        for value, expected in (("true", True), ("'true'", True), ("1", True), ("", False), ("false", False)):
            with mock.patch.dict("os.environ", {"MARKETAI_TEST_LADDER": value}):
                self.assertEqual(config.ladder_switch_on(), expected, value)
        with mock.patch.dict("os.environ", {}, clear=True):
            self.assertFalse(config.ladder_switch_on())
