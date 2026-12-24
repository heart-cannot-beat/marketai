"""What the API answers when the copy step refuses a command (#429).

``app.localization.copy`` refuses with ``CopyError``: the batch's TruthPackage is no longer current, the target
needs a translation the request did not describe, the copy version was superseded. ``claim-decisions`` and
``approve-copy`` reach those refusals, on ``/api/v1/localization`` and on the older ``/api/localization``. Each is
answered as a refusal that names its reason -- 422, the reason as ``code``, what it names in ``findings`` -- and
leaves the batch as it was.

Batches are built through the API with the fixtures of ``tests.test_localization_routes``. No paid call is made.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select

from app.adapters.persistence import models as m
from app.adapters.persistence.database import tenant_session
from app.localization.copy import CopyError
from app.main import app
from app.platform.http_identity import request_tenant_context
from tests.support.library_fixtures import LibraryFixtures
from tests.test_localization_batch import _make_market_policy_version
from tests import test_localization_routes as routes

PREFIXES = ("/api/v1/localization", "/api/localization")

#: Everything a refused command could have written.
WRITTEN = (m.LocalizationClaimDecisionSetRecord, m.LocalizationClaimDecisionRecord, m.LocalizedCopyVersionRecord,
           m.LocalizedCopyApprovalRecord, m.LocalizationBatchCommandRecord, m.OperationRecord, m.JobRecord)


class CopyRefusalFixtures(LibraryFixtures):
    setUp = routes.TestLocalizationRoutes.setUp
    _provision_entitlements = routes.TestLocalizationRoutes._provision_entitlements
    _winner = routes.TestLocalizationRoutes._winner
    _create_draft_via_http = routes.TestLocalizationRoutes._create_draft_via_http
    _analysis_recipe_hash = routes.TestLocalizationRoutes._analysis_recipe_hash
    _seed_analysis = routes.TestLocalizationRoutes._seed_analysis
    _start_preparation_body = routes.TestLocalizationRoutes._start_preparation_body

    #: The language of the market the next batch goes to; the source's is ``en-US``.
    target_locale = "en-US"

    def _market_target(self) -> tuple[str, str]:
        with tenant_session(self.ctx) as session:
            version = _make_market_policy_version(session, routes._next_market_id())
            policy = session.get(m.MarketPolicyRecord, version.market_policy_id)
            policy.locale = version.locale = self.target_locale
            return version.id, policy.market_id

    def prepared(self, tag: str) -> dict:
        """A batch whose TruthPackage is resolved and whose image is analysed: its claim is not decided yet."""
        draft = self._create_draft_via_http(tag)
        recipe = self._analysis_recipe_hash(tag)
        self._seed_analysis(draft["winner"], recipe, tag)
        started = self.client.post(f"/api/v1/localization/batches/{draft['batch_id']}/start-preparation",
                                   json=self._start_preparation_body(draft, recipe),
                                   headers={"Idempotency-Key": f"{tag}-start", "If-Match": str(self.page(draft)["revision"])})
        self.assertEqual(started.status_code, 200, started.text)
        return {**draft, "recipe": recipe}

    def page(self, draft: dict) -> dict:
        response = self.client.get(f"/api/v1/localization/batches/{draft['batch_id']}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def step(self, prefix: str, draft: dict, name: str, body: dict):
        """One command on the batch, at the revision its page shows."""
        return self.client.post(f"{prefix}/batches/{draft['batch_id']}/{name}", json=body, headers={
            "Idempotency-Key": m.new_id("ik"), "If-Match": str(self.page(draft)["revision"])})

    def decide(self, prefix: str, draft: dict, **changes):
        """Keep the image's one claim as it is."""
        return self.step(prefix, draft, "claim-decisions", {
            "asset_version_id": draft["winner"]["asset_version_id"], "target_market": draft["market"],
            "analysis_recipe_hash": draft["recipe"], "decisions": [{"claim_index": 0, "action": "preserve"}],
            "copy_policy_snapshot": {}, "source_locale": "en-US", "target_locale": self.target_locale,
            "requested_evidence_tier": "mock", **changes})

    def approve(self, prefix: str, draft: dict, copy_version_id: str):
        return self.step(prefix, draft, "approve-copy", {"copy_version_id": copy_version_id})

    def expire_truth(self, draft: dict) -> None:
        with tenant_session(self.ctx) as session:
            batch = session.get(m.LocalizationBatchRecord, draft["batch_id"])
            session.get(m.TruthPackageRecord, batch.truth_package_id).valid_until = (
                datetime.now(timezone.utc) - timedelta(seconds=1))

    def state(self, draft: dict) -> tuple:
        """The batch as its page shows it, and how many rows of each kind its Workspace holds."""
        page = self.page(draft)
        with tenant_session(self.ctx) as session:
            counts = tuple(session.scalar(select(func.count()).select_from(record).where(
                record.workspace_id == self.ctx.workspace_id)) for record in WRITTEN)
        return page["revision"], page["phase"], page["preparation_stage"], page["updated_at"], counts

    def assert_refused(self, response, code: str, findings: list[str]) -> dict:
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(response.headers["content-type"], "application/problem+json")
        problem = response.json()
        self.assertEqual((problem["status"], problem["code"], problem["title"]), (422, code, code))
        self.assertEqual(problem["findings"], findings)
        self.assertEqual(problem["detail"], ":".join([code, ",".join(findings)]) if findings else code)
        self.assertEqual(problem["type"], f"urn:marketai:error:{code.replace('_', '-')}")
        self.assertFalse(problem["retryable"])
        self.assertEqual(problem["trace_id"], response.headers["X-Trace-Id"])
        return problem


class TheRefusalIsAnsweredTests(CopyRefusalFixtures):
    def test_a_batch_whose_truth_package_went_stale_refuses_its_claim_decisions(self):
        draft = self.prepared("refusal-stale")
        self.expire_truth(draft)
        self.assertEqual(self.page(draft)["truth_freshness"], "stale")
        before = self.state(draft)
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                problem = self.assert_refused(self.decide(prefix, draft), "stale_truth_package", ["valid_until_expired"])
                self.assertTrue(problem["instance"].endswith("/batches/{batch_id}/claim-decisions"), problem["instance"])
                self.assertEqual(self.state(draft), before)

    def test_a_target_in_another_language_refuses_claim_decisions_that_do_not_say_how_to_translate(self):
        self.target_locale = "de-DE"
        draft = self.prepared("refusal-recipe")
        before = self.state(draft)
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                self.assert_refused(self.decide(prefix, draft), "missing_translation_recipe", ["request_only"])
                self.assertEqual(self.state(draft), before)

    def test_a_copy_version_that_was_superseded_refuses_its_approval(self):
        draft = self.prepared("refusal-superseded")
        decided = self.decide(PREFIXES[0], draft)
        self.assertEqual(decided.status_code, 200, decided.text)
        copy_version_id = decided.json()["copy_version_id"]
        with tenant_session(self.ctx) as session:
            session.get(m.LocalizedCopyVersionRecord, copy_version_id).state = "superseded"
        before = self.state(draft)
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                problem = self.assert_refused(self.approve(prefix, draft, copy_version_id),
                                              "cannot_approve_superseded_copy_version", [])
                self.assertTrue(problem["instance"].endswith("/batches/{batch_id}/approve-copy"), problem["instance"])
                self.assertEqual(self.state(draft), before)
        with tenant_session(self.ctx) as session:
            self.assertEqual(session.get(m.LocalizedCopyVersionRecord, copy_version_id).state, "superseded")

    def test_the_same_commands_still_go_through_when_nothing_is_wrong(self):
        draft = self.prepared("refusal-none")
        decided = self.decide(PREFIXES[0], draft)
        self.assertEqual(decided.status_code, 200, decided.text)
        approved = self.approve(PREFIXES[0], draft, decided.json()["copy_version_id"])
        self.assertEqual(approved.status_code, 200, approved.text)

    def test_another_workspace_is_told_the_batch_is_not_there(self):
        draft = self.prepared("refusal-other")
        decided = self.decide(PREFIXES[0], draft)
        self.assertEqual(decided.status_code, 200, decided.text)
        copy_version_id = decided.json()["copy_version_id"]
        again = self.prepared("refusal-other-stale")
        self.expire_truth(again)
        before = self.state(draft), self.state(again)
        revisions = {batch["batch_id"]: self.page(batch)["revision"] for batch in (draft, again)}
        for role in ("owner", "member"):
            other = self._make_context(role=role)
            app.dependency_overrides[request_tenant_context] = lambda other=other: other
            try:
                for prefix in PREFIXES:
                    with self.subTest(role=role, prefix=prefix):
                        headers = {"Idempotency-Key": m.new_id("ik")}
                        answers = (
                            self.client.post(f"{prefix}/batches/{again['batch_id']}/claim-decisions", headers={
                                **headers, "If-Match": str(revisions[again["batch_id"]])}, json={
                                "asset_version_id": again["winner"]["asset_version_id"], "target_market": again["market"],
                                "analysis_recipe_hash": again["recipe"], "decisions": [{"claim_index": 0, "action": "preserve"}],
                                "copy_policy_snapshot": {}, "source_locale": "en-US", "target_locale": "en-US",
                                "requested_evidence_tier": "mock"}),
                            self.client.post(f"{prefix}/batches/{draft['batch_id']}/approve-copy", headers={
                                **headers, "If-Match": str(revisions[draft["batch_id"]])},
                                json={"copy_version_id": copy_version_id}),
                        )
                        for answer in answers:
                            self.assertEqual((answer.status_code, answer.json()["code"]), (404, "localization_not_found"),
                                             answer.text)
            finally:
                app.dependency_overrides[request_tenant_context] = lambda: self.ctx
        self.assertEqual((self.state(draft), self.state(again)), before)


class CopyErrorTests(LibraryFixtures):
    def test_it_carries_its_code_and_what_the_code_names(self):
        stale = CopyError("stale_truth_package", ("valid_until_expired", "truth_package_superseded"))
        self.assertEqual((stale.code, stale.findings), (
            "stale_truth_package", ("valid_until_expired", "truth_package_superseded")))
        self.assertEqual(str(stale), "stale_truth_package:valid_until_expired,truth_package_superseded")
        plain = CopyError("missing_inventory")
        self.assertEqual((plain.code, plain.findings, str(plain)), ("missing_inventory", (), "missing_inventory"))
