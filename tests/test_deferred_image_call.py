"""Suppliers that accept a job and deliver later: submit, record the request id, then collect.

Only a fake platform defined here is used; nothing reaches the network."""
from __future__ import annotations

import asyncio
import json
import logging
import unittest
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import NoResultFound

from app import config
from app.adapters.blob_store_local import LocalFileBlobStore
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, GenerationRunRecord, JobRecord, new_id, utcnow
from app.entitlements.cost_models import (ProviderCallAttemptRecord, ProviderCostLedgerEntryRecord,
                                          SpendGuardrailRecord, SpendReservationRecord)
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.entitlements.models import EntitlementProjectionRecord
from app.generation.deferred_call import StillWaiting, wait_for
from app.generation.models import ProviderAttemptEventRecord, RunItemRecord
from app.generation.paid_execution import _prepare, execute_run_item
from app.main import app
from app.platform.http_identity import request_tenant_context
from app.platform.jobs import ClaimedJob, _frozen_system_context
from app.platform.ops_alerts import AlertCategory, Severity
from app.providers.adapter import ProviderCallRequest, ProviderDispatchError
from app.providers.base import reference_delivery_metadata
from app.providers.deferred import (CollectFailed, CollectFinished, CollectPending, DeferredImageProvider,
                                    SubmittedCall)
from tests.support.library_fixtures import LibraryFixtures, png_bytes


PNG_4x5 = png_bytes((80, 100))


class FakePlatform(DeferredImageProvider):
    """A platform that answers from a script: ``collect`` returns the given answers in order."""

    name = "fake"
    label = "Fake platform"
    single_wait_seconds = 30.0
    total_wait_seconds = 600.0

    def __init__(self, collect=(), submit_error=None, single_wait_seconds=None, total_wait_seconds=None):
        self.answers = list(collect)
        self.submit_error = submit_error
        self.submits = 0
        self.collects = 0
        self.collected_handles = []
        if single_wait_seconds is not None:
            self.single_wait_seconds = single_wait_seconds
        if total_wait_seconds is not None:
            self.total_wait_seconds = total_wait_seconds

    async def submit(self, request):
        self.submits += 1
        if self.submit_error is not None:
            raise self.submit_error
        return SubmittedCall(request_id="req-1", handle={"status": "/requests/req-1"},
                             metadata=reference_delivery_metadata(request.reference_inputs))

    async def collect(self, handle, credential):
        self.collects += 1
        self.collected_handles.append(handle)
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return answer


def _request():
    return ProviderCallRequest(prompt="Acme Charge power bank on a desk", reference_inputs=(),
                               aspect_ratio="4:5", image_size="1K", model="fake-1",
                               idempotency_key="item-1", credential=None)


def test_deferred_provider_has_no_single_call_entry():
    assert FakePlatform().deferred is True
    with pytest.raises(NotImplementedError):
        asyncio.run(FakePlatform().execute(_request()))


REPORTED = {"model": "fake-1", "outputs": 1, "charge": {"unit": "credits", "amount": "9", "usd": "0.009"}}
NO_CHARGE = {"model": None, "outputs": 0, "charge": None}
ZERO_CHARGE = {"model": "fake-1", "outputs": 0, "charge": {"unit": "credits", "amount": "0", "usd": "0"}}


def test_wait_for_sleeps_through_pending_and_lookup_errors_until_finished():
    finished = CollectFinished(PNG_4x5, REPORTED)
    platform = FakePlatform(collect=[CollectPending(0), ProviderDispatchError("may_have_dispatched", "502"), finished])
    slept = []

    async def sleep(seconds):
        slept.append(seconds)

    outcome = asyncio.run(wait_for(platform, {"status": "/requests/req-1"}, None, seconds=60,
                                   sleep=sleep, clock=lambda: 0.0))
    assert outcome is finished
    assert slept == [1, 2]


def test_wait_for_gives_up_after_its_seconds_with_the_last_suggestion():
    platform = FakePlatform(collect=[CollectPending(5), CollectPending(7)])
    now = [0.0]

    async def sleep(seconds):
        now[0] += seconds

    with pytest.raises(StillWaiting) as waiting:
        asyncio.run(wait_for(platform, {}, None, seconds=10, sleep=sleep, clock=lambda: now[0]))
    assert waiting.value.retry_after == 7
    assert platform.collects == 2


class TestDeferredCallRules(unittest.TestCase):
    """Rulings R15 and R16: how the platform's answers and lookup errors are read."""

    def _logger(self):
        logger = logging.getLogger("app.generation.deferred_call")
        self.addCleanup(setattr, logger, "disabled", logger.disabled)
        logger.disabled = False  # Alembic's fileConfig disables existing loggers
        return logger

    def test_only_a_consistent_no_charge_answer_releases(self):
        from app.generation.deferred_call import _nothing_charged

        def charge(amount=..., **extra):
            body = {"unit": "credits", "usd": None, **extra}
            if amount is not ...:
                body["amount"] = amount
            return {"model": "fake-1", "outputs": 0, "charge": body}

        for label, said, reported, released in (
            ("none, nothing reported", "none", NO_CHARGE, True),
            ("none, no reported key at all", "none", {}, True),
            ("none, zero", "none", charge("0.00"), True),
            ("none, a charge", "none", charge("0.02"), False),
            ("none, unreadable amount", "none", charge("a lot"), False),
            ("none, charge without amount", "none", charge(), False),
            ("none, charge not a mapping", "none", {"charge": "free"}, False),
            ("reported, 0", "reported", charge("0"), True),
            ("reported, 0.00", "reported", charge("0.00"), True),
            ("reported, a charge", "reported", charge("0.02"), False),
            ("reported, missing amount", "reported", charge(), False),
            ("reported, no charge", "reported", NO_CHARGE, False),
            ("reported, unreadable", "reported", charge("zero"), False),
            ("reported, not a number", "reported", charge(["0"]), False),
            ("unknown", "unknown", NO_CHARGE, False),
            ("unknown, zero", "unknown", charge("0"), False),
        ):
            with self.subTest(label):
                failed = CollectFailed("fake_failed", "", said, reported)
                self.assertIs(_nothing_charged(failed), released)

    def test_an_unreadable_reported_usd_never_raises_out_of_the_alert(self):
        from app.generation.deferred_call import alert_if_above_maximum

        class Session:
            def get(self, model, key):
                class Reservation:
                    maximum_provider_amount = Decimal("0.30")
                return Reservation()

        ctx = type("Ctx", (), {"workspace_id": "ws_acme"})()
        for label, reported in (("text usd", {"charge": {"usd": "a lot"}}),
                                ("list usd", {"charge": {"usd": ["0.45"]}}),
                                ("charge not a mapping", {"charge": "0.45"}),
                                ("reported not a mapping", None)):
            with self.subTest(label), patch("app.platform.ops_alerts.emit") as emit:
                alert_if_above_maximum(Session(), ctx, job_id="job_1", item_id="ri_1", reservation_id="sr_1",
                                       provider="openai", model="fake-1", reported=reported)
                emit.assert_not_called()

    def _wait(self, answers, *, seconds=0):
        platform = FakePlatform(collect=answers)
        slept = []

        async def sleep(value):
            slept.append(value)

        try:
            outcome = asyncio.run(wait_for(platform, {"status": "/requests/req-1"}, None, seconds=seconds,
                                           sleep=sleep, clock=lambda: 0.0))
        except StillWaiting as waiting:
            outcome = waiting
        return platform, slept, outcome

    def test_any_lookup_error_is_a_failed_lookup_logged_by_type_only(self):
        from app.generation.deferred_call import LOOKUP_ERROR_RETRY_SECONDS
        finished = CollectFinished(PNG_4x5, REPORTED)
        logger = self._logger()
        for error in (ProviderDispatchError("may_have_dispatched", "502 from req-1"),
                      RuntimeError("socket closed; handle /requests/req-1 key test-secret"),
                      KeyError("status"), ValueError("bad json"), TimeoutError()):
            with self.subTest(type(error).__name__), self.assertLogs(logger, level="WARNING") as logged:
                platform, slept, outcome = self._wait([error, finished], seconds=60)
                assert outcome is finished
                assert slept == [LOOKUP_ERROR_RETRY_SECONDS]
                output = "\n".join(logged.output)
                assert len(logged.output) == 1
                assert "deferred_lookup_failed" in output and type(error).__name__ in output
                assert "test-secret" not in output and "req-1" not in output and "bad json" not in output

    def test_an_answer_that_is_not_one_of_the_three_is_a_failed_lookup(self):
        from app.generation.deferred_call import LOOKUP_ERROR_RETRY_SECONDS
        finished = CollectFinished(PNG_4x5, REPORTED)
        logger = self._logger()
        for answer in (None, {"status": "done"}, "finished", PNG_4x5):
            with self.subTest(repr(answer)[:20]), self.assertLogs(logger, level="WARNING"):
                platform, slept, outcome = self._wait([answer, finished], seconds=60)
                assert outcome is finished
                assert slept == [LOOKUP_ERROR_RETRY_SECONDS]

    def test_an_unusable_retry_after_falls_back_to_the_failed_lookup_default(self):
        from app.generation.deferred_call import LOOKUP_ERROR_RETRY_SECONDS
        finished = CollectFinished(PNG_4x5, REPORTED)
        for retry_after in (None, "5", float("nan"), float("inf"), -1, -0.5, True, False, [5]):
            with self.subTest(retry_after=retry_after):
                platform, slept, outcome = self._wait([CollectPending(retry_after), finished], seconds=60)
                assert outcome is finished
                assert slept == [LOOKUP_ERROR_RETRY_SECONDS]
        with self.subTest("a usable suggestion is kept"):
            platform, slept, outcome = self._wait([CollectPending(7), finished], seconds=60)
            assert slept == [7]

    def test_cancelling_the_wait_passes_through(self):
        with pytest.raises(asyncio.CancelledError):
            self._wait([asyncio.CancelledError()], seconds=60)


class TestDeferredImageCall(LibraryFixtures):
    def setUp(self):
        self.context = self._make_context()
        self.product = self._product_id(self.context)
        app.dependency_overrides[request_tenant_context] = lambda: self.context
        self.addCleanup(app.dependency_overrides.pop, request_tenant_context, None)
        self.client = TestClient(app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)
        prices = patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps({
            "openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.30", "2K": "0.50"}}}))
        prices.start()
        self.addCleanup(prices.stop)
        self.blobs = LocalFileBlobStore(root=config.DATA_DIR / new_id("blobs"),
                                        public_base_url="http://localhost:9000", signing_secret=b"test-only")

    def _headers(self, revision=None):
        return {"Idempotency-Key": new_id("key"), **({"If-Match": f'"{revision}"'} if revision else {})}

    def _queued_item(self):
        """A ``byok`` item with a spend reservation, through the real HTTP and enqueue path.

        The recipe names an existing provider; the fake platform comes in through ``adapter=``."""
        self._eligible()
        return self._another_item()

    def _eligible(self):
        with tenant_session(self.context) as session:
            owner = self.owner_ctx(self.context)
            admin = CredentialAdmin(CredentialProtector.local_only())
            meta = admin.create(session, owner, credential_key="image-key", provider="openai", plaintext=b"test-secret")
            admin.bind(session, owner, binding_scope="generation", provider="openai",
                       credential_version_id=meta.credential_version_id)
            session.merge(EntitlementProjectionRecord(workspace_id=self.context.workspace_id, entitlement_version=1,
                          lease_sequence=1, semantic_hash="test", issued_at=utcnow(), valid_until=utcnow() + timedelta(days=1),
                          resolved_entitlements_json={"controlled_mock": True, "storage.bytes.max": 10 * 1024 ** 3}))
            session.add(SpendGuardrailRecord(workspace_id=self.context.workspace_id, budget_currency="USD",
                        per_operation_limit=Decimal("5"), rolling_24h_limit=Decimal("5"), period_limit=Decimal("5"),
                        outstanding_exposure_limit=Decimal("5"), created_at=utcnow(), updated_at=utcnow(), updated_by="owner"))

    def _another_item(self, prompt="Acme Charge power bank on a desk"):
        """One more queued item of the Workspace ``_eligible`` prepared, each a run of its own."""
        draft = self.client.post("/api/v1/generation/drafts", headers=self._headers(), json={
            "product_id": self.product, "provider": "openai", "model": config.OPENAI_IMAGE_MODEL,
            "execution_mode": "byok", "combination_strategy": {"mode": "single"},
            "selectors": {"prompt": prompt},
            "format_config": {"aspect_ratio": "4:5", "image_size": "1K", "variants": 1}}).json()
        preview = self.client.post(f"/api/v1/generation/drafts/{draft['id']}/previews",
                                   headers=self._headers(draft["revision"])).json()
        run = self.client.post("/api/v1/generation/runs", headers=self._headers(draft["revision"]),
                               json={"preview_id": preview["id"], "preview_hash": preview["preview_hash"]})
        self.assertEqual(run.status_code, 202, run.text)
        with tenant_session(self.context) as session:
            item_id = session.scalar(select(RunItemRecord.id).where(
                RunItemRecord.workspace_id == self.context.workspace_id,
                RunItemRecord.generation_run_id == run.json()["generation_run_id"]))
            job_id = session.scalar(select(JobRecord.id).where(
                JobRecord.workspace_id == self.context.workspace_id, JobRecord.resource_id == item_id))
        return job_id, item_id

    def _run(self, platform, job_id, item_id):
        asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs, adapter=platform))

    def _item(self, item_id):
        with tenant_session(self.context) as session:
            item = session.get(RunItemRecord, item_id)
            session.expunge(item)
            return item

    def _job(self, job_id):
        with tenant_session(self.context) as session:
            job = session.get(JobRecord, job_id)
            session.expunge(job)
            return job

    def _reservation(self, item_id):
        with tenant_session(self.context) as session:
            reservation = session.scalar(select(SpendReservationRecord).where(
                SpendReservationRecord.workspace_id == self.context.workspace_id,
                SpendReservationRecord.run_item_id == item_id))
            session.expunge(reservation)
            return reservation

    def _attempt_events(self, item_id):
        with tenant_session(self.context) as session:
            events = session.scalars(select(ProviderAttemptEventRecord).join(
                ProviderCallAttemptRecord,
                ProviderCallAttemptRecord.id == ProviderAttemptEventRecord.provider_call_attempt_id).where(
                ProviderAttemptEventRecord.workspace_id == self.context.workspace_id,
                ProviderCallAttemptRecord.run_item_id == item_id).order_by(ProviderAttemptEventRecord.sequence)).all()
            for event in events:
                session.expunge(event)
            return events

    def _event_types(self, item_id):
        return [event.event_type for event in self._attempt_events(item_id)]

    def _attempts(self, item_id):
        with tenant_session(self.context) as session:
            return session.scalars(select(ProviderCallAttemptRecord.id).where(
                ProviderCallAttemptRecord.workspace_id == self.context.workspace_id,
                ProviderCallAttemptRecord.run_item_id == item_id)).all()

    def _versions(self, item_id):
        with tenant_session(self.context) as session:
            return session.scalars(select(AssetVersionRecord.id).where(
                AssetVersionRecord.workspace_id == self.context.workspace_id,
                AssetVersionRecord.producing_run_item_id == item_id)).all()

    def _settlements(self, item_id):
        with tenant_session(self.context) as session:
            return session.scalars(select(ProviderCostLedgerEntryRecord.id).where(
                ProviderCostLedgerEntryRecord.workspace_id == self.context.workspace_id,
                ProviderCostLedgerEntryRecord.run_item_id == item_id,
                ProviderCostLedgerEntryRecord.entry_type.in_(("estimated_settlement", "release")))).all()

    def _accepted_and_waiting(self):
        """An item whose platform accepted the job and had no picture within the first run's wait."""
        job_id, item_id = self._queued_item()
        first = FakePlatform(single_wait_seconds=0, collect=[CollectPending(5)])
        with pytest.raises(StillWaiting):
            self._run(first, job_id, item_id)
        assert first.submits == 1
        return job_id, item_id

    def test_accepted_call_is_recorded_before_waiting_and_finishes_as_usual(self):
        platform = FakePlatform(collect=[CollectPending(0), CollectFinished(PNG_4x5, REPORTED)])
        job_id, item_id = self._queued_item()
        self._run(platform, job_id, item_id)
        assert platform.submits == 1
        assert self._item(item_id).state == "succeeded"
        events = self._attempt_events(item_id)
        assert [e.event_type for e in events] == ["dispatch_started", "provider_accepted", "usage_reported", "response_received"]
        accepted = events[1]
        assert accepted.request_id == "req-1"
        assert accepted.payload_json["request_id"] == "req-1"
        assert accepted.payload_json["handle"] == {"status": "/requests/req-1"}
        assert accepted.payload_json["idempotency_key_accepted"] is False
        assert accepted.payload_json["accepted_at"]
        assert "test-secret" not in json.dumps(accepted.payload_json)
        assert events[2].payload_json == {"usage": REPORTED["charge"]}
        assert self._job(job_id).safe_to_retry_after_crash is True
        assert events[3].payload_json["provider_request_id"] == "req-1"
        assert events[3].payload_json["waited_seconds"] >= 0
        assert self._reservation(item_id).state == "settled"

    def test_acceptance_is_committed_before_the_first_lookup(self):
        seen = []

        class Watching(FakePlatform):
            async def collect(inner, handle, credential):
                seen.append(self._event_types(item_id))
                return await super().collect(handle, credential)

        platform = Watching(collect=[CollectFinished(PNG_4x5, REPORTED)])
        job_id, item_id = self._queued_item()
        self._run(platform, job_id, item_id)
        assert seen == [["dispatch_started", "provider_accepted"]]

    def test_refused_submit_is_not_dispatched_and_releases(self):
        platform = FakePlatform(submit_error=ProviderDispatchError(dispatch_certainty="not_dispatched", message="fake_402"))
        job_id, item_id = self._queued_item()
        self._run(platform, job_id, item_id)
        assert self._item(item_id).state == "failed"
        assert self._reservation(item_id).state == "released"
        assert "provider_accepted" not in self._event_types(item_id)
        assert platform.collects == 0

    def test_lost_submit_answer_is_uncertain_and_never_sent_again(self):
        platform = FakePlatform(submit_error=ProviderDispatchError(dispatch_certainty="may_have_dispatched", message="timeout"))
        job_id, item_id = self._queued_item()
        self._run(platform, job_id, item_id)
        self._run(platform, job_id, item_id)
        assert platform.submits == 1
        assert self._item(item_id).state == "uncertain"
        assert self._reservation(item_id).state == "uncertain"

    def test_job_that_ran_out_of_time_resumes_by_request_id_without_a_second_submit(self):
        platform = FakePlatform(single_wait_seconds=0, collect=[CollectPending(5), CollectFinished(PNG_4x5, REPORTED)])
        job_id, item_id = self._queued_item()
        with pytest.raises(StillWaiting) as waiting:
            self._run(platform, job_id, item_id)
        assert waiting.value.retry_after == 5
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"
        assert self._job(job_id).safe_to_retry_after_crash is True
        self._run(platform, job_id, item_id)   # the job is leased again while the item is running
        assert platform.submits == 1
        assert platform.collected_handles == [{"status": "/requests/req-1"}] * 2
        assert self._item(item_id).state == "succeeded"
        assert len(self._attempts(item_id)) == 1          # no second call was opened
        assert self._event_types(item_id) == ["dispatch_started", "provider_accepted", "usage_reported", "response_received"]
        assert self._attempt_events(item_id)[-1].payload_json["provider_request_id"] == "req-1"
        assert self._reservation(item_id).state == "settled"
        assert len(self._versions(item_id)) == 1

    def test_running_item_without_a_request_id_is_uncertain_as_before(self):
        # The platform may have accepted the job, but the Worker vanished before storing its request id.
        job_id, item_id = self._queued_item()
        with tenant_session(self.context) as session:
            _prepare(session, self.context, job_id, item_id)
        assert self._event_types(item_id) == ["dispatch_started"]
        platform = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])
        self._run(platform, job_id, item_id)
        assert platform.submits == 0 and platform.collects == 0
        assert self._item(item_id).state == "uncertain"
        assert self._reservation(item_id).state == "uncertain"

    def test_past_the_total_wait_without_a_key_the_item_is_uncertain_without_a_lookup(self):
        # R19: past the total wait one last lookup decides (``test_past_the_total_wait_one_last_lookup_decides``);
        # without a usable key there is none, and the outcome is uncertain at once.
        job_id, item_id = self._accepted_and_waiting()
        with tenant_session(self.context) as session:
            CredentialAdmin(CredentialProtector.local_only()).revoke(
                session, self.owner_ctx(self.context), credential_key="image-key", reason="rotated")
        platform = FakePlatform(total_wait_seconds=0, collect=[CollectFinished(PNG_4x5, REPORTED)])
        self._run(platform, job_id, item_id)
        assert platform.submits == 0 and platform.collects == 0
        assert self._item(item_id).state == "uncertain"
        assert self._reservation(item_id).state == "uncertain"
        assert self._versions(item_id) == []

    def test_key_removed_while_waiting_keeps_waiting_and_never_releases(self):
        job_id, item_id = self._accepted_and_waiting()
        with tenant_session(self.context) as session:
            CredentialAdmin(CredentialProtector.local_only()).revoke(
                session, self.owner_ctx(self.context), credential_key="image-key", reason="rotated")
        platform = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])
        with pytest.raises(StillWaiting) as waiting:
            self._run(platform, job_id, item_id)
        assert waiting.value.retry_after == 60
        assert platform.submits == 0 and platform.collects == 0
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"
        assert self._settlements(item_id) == []
        # Still without a key once the total wait is over: uncertain, never "not dispatched".
        self._run(FakePlatform(total_wait_seconds=0), job_id, item_id)
        assert self._item(item_id).state == "uncertain"
        assert self._reservation(item_id).state == "uncertain"

    def test_two_resumes_store_one_version_and_settle_once(self):
        # The same picture both times (its stored copy is identical), and a different one (the store refuses it).
        for later_picture in (PNG_4x5, png_bytes((80, 100), colour=(0, 90, 200))):
            with self.subTest(same_picture=later_picture == PNG_4x5):
                self.context = self._make_context()                # each case in its own workspace
                self.product = self._product_id(self.context)
                job_id, item_id = self._accepted_and_waiting()
                second = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])
                states_seen_by_first = []

                class FirstStillLooking(FakePlatform):
                    async def collect(inner, handle, credential):
                        # The lease expired and another Worker ran the same job to the end meanwhile.
                        await execute_run_item(self.context, job_id, item_id, self.blobs, adapter=second)
                        states_seen_by_first.append(self._item(item_id).state)
                        return await super().collect(handle, credential)

                first = FirstStillLooking(collect=[CollectFinished(later_picture, REPORTED)])
                self._run(first, job_id, item_id)
                assert states_seen_by_first == ["succeeded"]       # the two runs really interleaved
                assert first.submits == second.submits == 0
                assert first.collects == second.collects == 1
                assert self._item(item_id).state == "succeeded"
                assert len(self._versions(item_id)) == 1
                assert len(self._settlements(item_id)) == 1
                assert self._reservation(item_id).state == "settled"
                events = self._event_types(item_id)
                assert events.count("response_received") == 1
                assert events.count("usage_reported") == 1             # both runs saw the charge; it is kept once
                assert "failure_classified" not in events

    def test_another_workspace_cannot_resume_the_item(self):
        job_id, item_id = self._accepted_and_waiting()
        other = self._make_context().for_system_execution()
        platform = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])
        with pytest.raises(NoResultFound):
            asyncio.run(execute_run_item(other, job_id, item_id, self.blobs, adapter=platform))
        assert platform.submits == 0 and platform.collects == 0
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"

    def test_worker_defers_a_waiting_job(self):
        from app.worker_runtime import WorkerRuntime
        job_id, item_id = self._queued_item()
        owner = "deferred-image-worker"
        with tenant_session(self.context) as session:
            job = session.get(JobRecord, job_id)
            attempt_before = job.attempt
            job.attempt, job.state, job.lease_owner = attempt_before + 1, "leased", owner
            job.lease_expires_at = utcnow() + timedelta(minutes=5)
            claimed = ClaimedJob(job.id, job.type, job.payload_json, job.attempt, job.max_attempts, owner,
                                 _frozen_system_context(job))
        platform = FakePlatform(single_wait_seconds=0, collect=[CollectPending(5)])
        with patch("app.generation.paid_execution.get_provider", return_value=platform):
            asyncio.run(WorkerRuntime(owner=owner)._generation_run_item(claimed))
        assert platform.submits == 1
        job = self._job(job_id)
        assert job.state == "retry_wait"
        assert job.error_code == "waiting_on_provider"
        assert job.attempt == attempt_before
        assert job.lease_owner is None
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"

    # -- a platform that takes only so many images at once (#366) ---------------------------------

    def _limited(self, limit, **kwargs):
        platform = FakePlatform(single_wait_seconds=0, **kwargs)
        platform.max_in_flight = limit
        return platform

    def test_an_item_past_the_platforms_limit_waits_in_the_queue_and_is_submitted_once_later(self):
        from app.generation.deferred_call import WaitingForSlot, in_flight
        job_a, item_a = self._queued_item()
        job_b, item_b = self._another_item("Acme Charge power bank in a bag")
        job_c, item_c = self._another_item("Acme Charge power bank on a train")
        platform = self._limited(2, collect=[CollectPending(5), CollectPending(5)])
        for job_id, item_id in ((job_a, item_a), (job_b, item_b)):
            with pytest.raises(StillWaiting) as waiting:
                self._run(platform, job_id, item_id)
            assert not isinstance(waiting.value, WaitingForSlot)
        assert platform.submits == 2
        with tenant_session(self.context) as session:
            assert in_flight(session, self.context, "openai") == 2
        # The third finds the platform full: nothing of it is started.
        with pytest.raises(WaitingForSlot) as full:
            self._run(platform, job_c, item_c)
        assert (full.value.code, full.value.retry_after) == ("waiting_for_platform_slot", 10.0)
        assert platform.submits == 2
        assert self._item(item_c).state == "pending"
        assert self._reservation(item_c).state == "reserved"
        assert self._attempts(item_c) == [] and self._attempt_events(item_c) == []
        # Asking again while it is still full changes nothing.
        with pytest.raises(WaitingForSlot):
            self._run(platform, job_c, item_c)
        assert platform.submits == 2 and self._attempts(item_c) == []
        # The first is delivered: a place is free, and the third is submitted -- once.
        platform.answers = [CollectFinished(PNG_4x5, REPORTED), CollectPending(5)]
        self._run(platform, job_a, item_a)
        assert self._item(item_a).state == "succeeded"
        with pytest.raises(StillWaiting) as waiting:
            self._run(platform, job_c, item_c)
        assert not isinstance(waiting.value, WaitingForSlot)
        assert platform.submits == 3
        assert self._item(item_c).state == "running"
        assert len(self._attempts(item_c)) == 1
        # An image the platform already has is never held back by the limit: it is only looked up.
        platform.answers = [CollectFinished(PNG_4x5, REPORTED), CollectFinished(PNG_4x5, REPORTED)]
        self._run(platform, job_b, item_b)
        self._run(platform, job_c, item_c)
        assert platform.submits == 3
        assert [self._item(i).state for i in (item_a, item_b, item_c)] == ["succeeded"] * 3

    def test_the_place_is_decided_again_when_the_item_is_prepared(self):
        """Two Worker lanes may both see a free place before either takes it: the one that prepares second
        finds it taken, inside the transaction that would have started its call."""
        from app.generation.deferred_call import WaitingForSlot
        job_a, item_a = self._queued_item()
        job_b, item_b = self._another_item("Acme Charge power bank in a bag")
        platform = self._limited(1, collect=[CollectPending(5)])
        with pytest.raises(StillWaiting):
            self._run(platform, job_a, item_a)
        with pytest.raises(WaitingForSlot), tenant_session(self.context.for_system_execution()) as session:
            _prepare(session, self.context.for_system_execution(), job_b, item_b, provider=platform)
        assert self._item(item_b).state == "pending"
        assert self._reservation(item_b).state == "reserved"
        assert self._attempts(item_b) == []

    def test_a_platform_without_a_limit_is_never_held_back(self):
        job_a, item_a = self._queued_item()
        job_b, item_b = self._another_item("Acme Charge power bank in a bag")
        platform = FakePlatform(single_wait_seconds=0, collect=[CollectPending(5), CollectPending(5)])
        assert platform.max_in_flight is None
        for job_id, item_id in ((job_a, item_a), (job_b, item_b)):
            with pytest.raises(StillWaiting):
                self._run(platform, job_id, item_id)
        assert platform.submits == 2

    def test_a_supplier_that_answers_at_once_has_no_limit(self):
        from unittest.mock import AsyncMock
        from app.providers.adapter import ProviderCallResult
        job_a, item_a = self._queued_item()
        job_b, item_b = self._another_item("Acme Charge power bank in a bag")
        waiting = self._limited(1, collect=[CollectPending(5)])
        with pytest.raises(StillWaiting):
            self._run(waiting, job_a, item_a)
        # A test double that answers any attribute, as the suppliers that answer in one call are doubled.
        at_once = AsyncMock()
        at_once.execute.return_value = ProviderCallResult(PNG_4x5, "external-request", False)
        asyncio.run(execute_run_item(self.context, job_b, item_b, self.blobs, adapter=at_once))
        assert self._item(item_b).state == "succeeded"

    def test_only_this_workspaces_images_with_this_supplier_take_a_place(self):
        from app.generation.deferred_call import in_flight
        job_id, item_id = self._accepted_and_waiting()
        other = self._make_context()
        with tenant_session(self.context) as session:
            assert in_flight(session, self.context, "openai") == 1
            assert in_flight(session, self.context, "mage") == 0
        with tenant_session(other) as session:
            assert in_flight(session, other, "openai") == 0
        # So another Workspace on the same platform starts its own image while this one's is waiting.
        mine, product = self.context, self.product
        self.context, self.product = other, self._product_id(other)
        theirs_job, theirs_item = self._queued_item()
        platform = self._limited(1, collect=[CollectPending(5)])
        with pytest.raises(StillWaiting):
            self._run(platform, theirs_job, theirs_item)
        assert platform.submits == 1
        self.context, self.product = mine, product
        assert self._item(item_id).state == "running"

    def test_worker_defers_a_job_waiting_for_a_place_without_spending_an_attempt(self):
        from app.worker_runtime import WorkerRuntime
        job_a, item_a = self._queued_item()
        job_b, item_b = self._another_item("Acme Charge power bank in a bag")
        platform = self._limited(1, collect=[CollectPending(5)])
        with pytest.raises(StillWaiting):
            self._run(platform, job_a, item_a)
        owner = "platform-limit-worker"
        with tenant_session(self.context) as session:
            job = session.get(JobRecord, job_b)
            attempt_before = job.attempt
            job.attempt, job.state, job.lease_owner = attempt_before + 1, "leased", owner
            job.lease_expires_at = utcnow() + timedelta(minutes=5)
            claimed = ClaimedJob(job.id, job.type, job.payload_json, job.attempt, job.max_attempts, owner,
                                 _frozen_system_context(job))
        with patch("app.generation.paid_execution.get_provider", return_value=platform):
            asyncio.run(WorkerRuntime(owner=owner)._generation_run_item(claimed))
        assert platform.submits == 1
        job = self._job(job_b)
        assert (job.state, job.error_code, job.attempt, job.lease_owner) == (
            "retry_wait", "waiting_for_platform_slot", attempt_before, None)
        assert self._item(item_b).state == "pending"
        assert self._reservation(item_b).state == "reserved"

    def test_a_cancelled_run_is_closed_even_while_the_platform_is_full(self):
        job_a, item_a = self._queued_item()
        job_b, item_b = self._another_item("Acme Charge power bank in a bag")
        platform = self._limited(1, collect=[CollectPending(5)])
        with pytest.raises(StillWaiting):
            self._run(platform, job_a, item_a)
        with tenant_session(self.context) as session:
            item = session.get(RunItemRecord, item_b)
            session.get(GenerationRunRecord, item.generation_run_id).status = "cancelled"
        self._run(platform, job_b, item_b)
        assert self._item(item_b).state == "cancelled"
        assert platform.submits == 1

    def test_reported_charge_is_recorded_once_per_attempt(self):
        from app.generation.deferred_call import record_reported_charge
        job_id, item_id = self._accepted_and_waiting()
        attempt_id = self._attempts(item_id)[0]
        with tenant_session(self.context) as session:
            assert record_reported_charge(session, self.context, attempt_id=attempt_id,
                                          reported={**REPORTED, "charge": None}) is False
            assert record_reported_charge(session, self.context, attempt_id=attempt_id, reported=REPORTED) is True
            assert record_reported_charge(session, self.context, attempt_id=attempt_id, reported=REPORTED) is False
        assert self._event_types(item_id).count("usage_reported") == 1

    def test_key_that_fails_to_open_keeps_waiting_and_is_logged_without_the_key(self):
        job_id, item_id = self._accepted_and_waiting()

        class BrokenKms:
            def open(self, envelope, context):
                raise ValueError("decrypt failed for test-secret")   # a message that carries key material

        logger = logging.getLogger("app.generation.deferred_call")
        self.addCleanup(setattr, logger, "disabled", logger.disabled)
        logger.disabled = False  # Alembic's fileConfig disables existing loggers
        platform = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])
        with patch("app.entitlements.credential_protector.CredentialProtector.local_only", return_value=BrokenKms()), \
             self.assertLogs(logger, level="WARNING") as logged:
            with pytest.raises(StillWaiting):
                self._run(platform, job_id, item_id)
        assert platform.submits == 0 and platform.collects == 0
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"
        output = "\n".join(logged.output)
        assert "deferred_lookup_key_unavailable" in output
        assert self.context.workspace_id in output and item_id in output and "openai" in output
        assert "ValueError" in output
        assert "test-secret" not in output

    # -- The platform answered "failed" after accepting the job (Task 1.4) ---------------------------------

    def _fresh_workspace(self):
        self.context = self._make_context()
        self.product = self._product_id(self.context)

    def _last_event(self, item_id, event_type):
        return [e for e in self._attempt_events(item_id) if e.event_type == event_type][-1]

    def _ledger(self, item_id):
        with tenant_session(self.context) as session:
            rows = session.scalars(select(ProviderCostLedgerEntryRecord).where(
                ProviderCostLedgerEntryRecord.workspace_id == self.context.workspace_id,
                ProviderCostLedgerEntryRecord.run_item_id == item_id)).all()
            for row in rows:
                session.expunge(row)
            return rows

    def _provider_calls(self, item_id):
        from app.entitlements.usage_models import UsageEventRecord
        attempt_ids = set(self._attempts(item_id))
        with tenant_session(self.context) as session:
            rows = session.scalars(select(UsageEventRecord).where(
                UsageEventRecord.workspace_id == self.context.workspace_id)).all()
            return [row.execution_mode for row in rows if row.source_resource_id in attempt_ids]

    def test_platform_failure_after_acceptance_is_terminal(self):
        for charge, reported, reservation_state in (
            ("none", NO_CHARGE, "released"),
            ("reported", ZERO_CHARGE, "released"),
            ("reported", REPORTED, "settled"),      # settled at the maximum, the reported charge kept as evidence (D5)
            ("unknown", NO_CHARGE, "settled"),
        ):
            with self.subTest(charge=charge, reported=reported["charge"]):
                self._fresh_workspace()
                platform = FakePlatform(collect=[CollectFailed("fake_moderation", "blocked", charge, reported)])
                job_id, item_id = self._queued_item()
                self._run(platform, job_id, item_id)
                assert platform.submits == 1 and platform.collects == 1
                item = self._item(item_id)
                assert item.state == "failed"
                assert item.error_summary.startswith("provider_reported_failure: fake_moderation")
                reservation = self._reservation(item_id)
                assert reservation.state == reservation_state
                [entry] = self._ledger(item_id)
                if reservation_state == "settled":
                    assert entry.entry_type == "estimated_settlement"
                    assert entry.provider_amount == reservation.maximum_provider_amount
                else:
                    assert entry.entry_type == "release"
                classified = self._last_event(item_id, "failure_classified")
                assert classified.payload_json["classification"] == "terminal"
                assert classified.payload_json["code"] == "provider_reported_failure"
                assert classified.payload_json["provider"] == {"code": "fake_moderation", "said": "blocked"}
                assert classified.payload_json["waited_seconds"] >= 0
                assert classified.request_id == "req-1"
                types = self._event_types(item_id)
                assert types.count("usage_reported") == (1 if reported["charge"] else 0)
                if reported["charge"]:
                    assert self._last_event(item_id, "usage_reported").payload_json == {"usage": reported["charge"]}
                assert "response_received" not in types
                assert self._provider_calls(item_id) == ["byok"]   # the call happened
                assert self._versions(item_id) == []
                # A failed item is done: a later run of the Job neither submits nor looks it up again.
                self._run(platform, job_id, item_id)
                assert platform.submits == 1 and platform.collects == 1

    def test_two_runs_that_both_see_the_platform_failure_record_it_once(self):
        job_id, item_id = self._accepted_and_waiting()
        failed = CollectFailed("fake_moderation", "blocked", "reported", REPORTED)
        second = FakePlatform(collect=[failed])
        states_seen_by_first = []

        class FirstStillLooking(FakePlatform):
            async def collect(inner, handle, credential):
                await execute_run_item(self.context, job_id, item_id, self.blobs, adapter=second)
                states_seen_by_first.append(self._item(item_id).state)
                return await super().collect(handle, credential)

        first = FirstStillLooking(collect=[failed])
        self._run(first, job_id, item_id)
        assert states_seen_by_first == ["failed"]          # the two runs really interleaved
        assert first.submits == second.submits == 0
        assert first.collects == second.collects == 1
        assert self._item(item_id).state == "failed"
        events = self._event_types(item_id)
        assert events.count("failure_classified") == 1
        assert events.count("usage_reported") == 1
        assert len(self._settlements(item_id)) == 1
        assert self._reservation(item_id).state == "settled"
        assert self._provider_calls(item_id) == ["byok"]

    def test_reported_charge_above_the_maximum_raises_an_alert(self):
        above = {"model": "fake-1", "outputs": 1, "charge": {"unit": "credits", "amount": "450", "usd": "0.45"}}
        for outcome, final_state in ((CollectFinished(PNG_4x5, above), "succeeded"),
                                     (CollectFailed("fake_failed", "render error", "reported", above), "failed")):
            with self.subTest(outcome=type(outcome).__name__):
                self._fresh_workspace()
                job_id, item_id = self._queued_item()
                with patch("app.platform.ops_alerts.emit") as emit:
                    self._run(FakePlatform(collect=[outcome]), job_id, item_id)
                emit.assert_called_once()
                (severity, category, summary), kwargs = emit.call_args
                assert severity is Severity.WARNING
                assert category is AlertCategory.BUDGET and summary == "generation charge above maximum"
                assert kwargs["workspace_id"] == self.context.workspace_id
                assert kwargs["job_id"] == job_id
                assert kwargs["details"] == {"provider": "openai", "model": config.OPENAI_IMAGE_MODEL,
                                             "run_item_id": item_id, "reported_usd": "0.45",
                                             "maximum_usd": str(self._reservation(item_id).maximum_provider_amount)}
                assert self._item(item_id).state == final_state      # the alert never changes the outcome
                assert self._reservation(item_id).state == "settled"

    def test_alert_failure_does_not_change_the_outcome_and_no_alert_within_the_maximum(self):
        above = {"model": "fake-1", "outputs": 1, "charge": {"unit": "credits", "amount": "450", "usd": "0.45"}}
        job_id, item_id = self._queued_item()
        with patch("app.platform.ops_alerts.emit", side_effect=RuntimeError("log sink down")) as broken:
            self._run(FakePlatform(collect=[CollectFinished(PNG_4x5, above)]), job_id, item_id)
        broken.assert_called_once()
        assert self._item(item_id).state == "succeeded"
        assert self._reservation(item_id).state == "settled"
        self._fresh_workspace()
        job_id, item_id = self._queued_item()
        with patch("app.platform.ops_alerts.emit") as emit:
            self._run(FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)]), job_id, item_id)
        emit.assert_not_called()
        assert self._item(item_id).state == "succeeded"

    def test_cancelling_while_waiting_does_not_release_the_reservation(self):
        # Review Focus 4: the platform may finish and charge for the picture whatever the user cancels.
        job_id, item_id = self._accepted_and_waiting()
        with tenant_session(self.context) as session:
            run = session.get(GenerationRunRecord, session.get(RunItemRecord, item_id).generation_run_id)
            run_id, revision = run.id, run.revision
        cancelled = self.client.post(f"/api/v1/generation/runs/{run_id}/cancel", headers=self._headers(revision))
        assert cancelled.status_code == 200, cancelled.text
        with tenant_session(self.context) as session:
            assert session.get(GenerationRunRecord, run_id).status == "cancelled"
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"
        assert self._settlements(item_id) == []
        # The next run only looks the accepted job up, and settles what the platform did.
        platform = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])
        self._run(platform, job_id, item_id)
        assert platform.submits == 0 and platform.collects == 1
        assert self._reservation(item_id).state == "settled"
        assert [entry.entry_type for entry in self._ledger(item_id)] == ["estimated_settlement"]

    # -- Final-review fixes (R14-R19) ------------------------------------------------------------------

    def _logger(self):
        logger = logging.getLogger("app.generation.deferred_call")
        self.addCleanup(setattr, logger, "disabled", logger.disabled)
        logger.disabled = False  # Alembic's fileConfig disables existing loggers
        return logger

    def test_outcome_events_carry_the_reported_model_and_output_count(self):
        # R17: only model and outputs, each only when given; the charge stays in usage_reported.
        for label, outcome, event_type, expected in (
            ("finished", CollectFinished(PNG_4x5, REPORTED), "response_received", {"model": "fake-1", "outputs": 1}),
            ("failed", CollectFailed("fake_failed", "render error", "unknown", REPORTED), "failure_classified",
             {"model": "fake-1", "outputs": 1}),
            ("failed, model not given", CollectFailed("fake_failed", "", "none", NO_CHARGE), "failure_classified",
             {"outputs": 0}),
            ("failed, nothing given", CollectFailed("fake_failed", "", "unknown", {}), "failure_classified", None),
        ):
            with self.subTest(label):
                self._fresh_workspace()
                job_id, item_id = self._queued_item()
                self._run(FakePlatform(collect=[outcome]), job_id, item_id)
                payload = self._last_event(item_id, event_type).payload_json
                if expected is None:
                    assert "reported" not in payload
                else:
                    assert payload["reported"] == expected
                assert "charge" not in json.dumps(payload.get("reported", {}))

    def test_a_failure_to_record_the_reported_charge_never_changes_the_outcome(self):
        from sqlalchemy.exc import IntegrityError
        from app.generation import deferred_call
        real_append = deferred_call.append_event

        def append(session, **kwargs):
            event = real_append(session, **kwargs)
            if kwargs["event_type"] == "usage_reported":
                session.flush()
                raise IntegrityError("INSERT provider_attempt_events", {}, Exception("duplicate sequence"))
            return event

        logger = self._logger()
        for outcome, final_state, reservation_state in (
                (CollectFinished(PNG_4x5, REPORTED), "succeeded", "settled"),
                (CollectFailed("fake_failed", "render error", "reported", ZERO_CHARGE), "failed", "released")):
            with self.subTest(type(outcome).__name__):
                self._fresh_workspace()
                job_id, item_id = self._queued_item()
                with patch.object(deferred_call, "append_event", side_effect=append), \
                     self.assertLogs(logger, level="WARNING") as logged:
                    self._run(FakePlatform(collect=[outcome]), job_id, item_id)
                assert self._item(item_id).state == final_state
                assert self._reservation(item_id).state == reservation_state
                types = self._event_types(item_id)
                assert "usage_reported" not in types
                assert types[-1] in ("response_received", "failure_classified")
                output = "\n".join(logged.output)
                assert "deferred_reported_charge_not_recorded" in output and "IntegrityError" in output
                assert "duplicate sequence" not in output

    def test_a_submit_without_a_request_id_is_uncertain_and_never_sent_again(self):
        # M2: the platform may have accepted the job, but there is nothing to look it up by.
        for label, answer in (("empty", SubmittedCall("", {}, {})), ("blank", SubmittedCall("   ", {}, {})),
                              ("not text", SubmittedCall(None, {}, {})),
                              ("not a submitted call", {"request_id": "req-1"}), ("nothing", None)):
            with self.subTest(label):
                self._fresh_workspace()

                class NoRequestId(FakePlatform):
                    async def submit(inner, request):
                        inner.submits += 1
                        return answer

                platform = NoRequestId(collect=[CollectFinished(PNG_4x5, REPORTED)])
                job_id, item_id = self._queued_item()
                self._run(platform, job_id, item_id)
                self._run(platform, job_id, item_id)
                assert platform.submits == 1 and platform.collects == 0
                assert self._item(item_id).state == "uncertain"
                assert self._reservation(item_id).state == "uncertain"
                assert "provider_accepted" not in self._event_types(item_id)

    def test_a_run_that_stands_aside_says_so_in_the_log(self):
        # M3: one info line naming the Workspace and the run item, on the success and the failure path.
        logger = self._logger()
        for answer in (CollectFinished(PNG_4x5, REPORTED), CollectFailed("fake_failed", "blocked", "unknown", NO_CHARGE),
                       RuntimeError("store down")):
            with self.subTest(type(answer).__name__):
                self._fresh_workspace()
                job_id, item_id = self._accepted_and_waiting()
                second = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])

                class FirstStillLooking(FakePlatform):
                    async def collect(inner, handle, credential):
                        await execute_run_item(self.context, job_id, item_id, self.blobs, adapter=second)
                        return await super().collect(handle, credential)

                first = FirstStillLooking(collect=[answer if not isinstance(answer, Exception)
                                                   else CollectFinished(b"not a picture", REPORTED)])
                with self.assertLogs(logger, level="INFO") as logged:
                    self._run(first, job_id, item_id)
                stood_aside = [line for line in logged.output if "deferred_run_stood_aside" in line]
                assert len(stood_aside) == 1
                assert self.context.workspace_id in stood_aside[0] and item_id in stood_aside[0]
                assert self._item(item_id).state == "succeeded"

    def test_a_resumed_run_that_ends_in_a_platform_failure(self):
        # M4: acceptance already recorded, then a fresh run whose only lookup answers "failed".
        job_id, item_id = self._accepted_and_waiting()
        platform = FakePlatform(collect=[CollectFailed("fake_failed", "render error", "unknown", NO_CHARGE)])
        self._run(platform, job_id, item_id)
        assert platform.submits == 0 and platform.collects == 1
        item = self._item(item_id)
        assert item.state == "failed"
        assert item.error_summary.startswith("provider_reported_failure: fake_failed")
        assert self._reservation(item_id).state == "settled"      # D5: "unknown" settles at the maximum
        assert [entry.entry_type for entry in self._ledger(item_id)] == ["estimated_settlement"]
        assert self._event_types(item_id).count("failure_classified") == 1

    def test_past_the_total_wait_one_last_lookup_decides(self):
        # R19: one lookup without sleeping; only no answer (or no key) is uncertain.
        for label, answer, final_state, reservation_state in (
            ("finished", CollectFinished(PNG_4x5, REPORTED), "succeeded", "settled"),
            ("failed", CollectFailed("fake_failed", "render error", "unknown", NO_CHARGE), "failed", "settled"),
            ("pending", CollectPending(5), "uncertain", "uncertain"),
            ("failed lookup", RuntimeError("platform 503"), "uncertain", "uncertain"),
        ):
            with self.subTest(label):
                self._fresh_workspace()
                job_id, item_id = self._accepted_and_waiting()
                platform = FakePlatform(total_wait_seconds=0, collect=[answer, CollectFinished(PNG_4x5, REPORTED)])
                with patch("asyncio.sleep", side_effect=AssertionError("no sleep past the total wait")):
                    self._run(platform, job_id, item_id)
                assert platform.submits == 0 and platform.collects == 1
                item = self._item(item_id)
                assert item.state == final_state
                assert self._reservation(item_id).state == reservation_state
                assert len(self._versions(item_id)) == (1 if final_state == "succeeded" else 0)
                assert len(self._settlements(item_id)) == (1 if reservation_state == "settled" else 0)
                if final_state == "failed":
                    assert item.error_summary.startswith("provider_reported_failure: fake_failed")
                if final_state == "uncertain":
                    assert item.error_summary == "provider_outcome_unknown"
                    assert self._settlements(item_id) == []

    def test_a_deferred_job_wakes_at_the_total_wait(self):
        # R19: the delay is at most the time left until the total wait, and never below the minimum.
        from app.generation import deferred_call
        from app.generation.deferred_call import AcceptedCall, MINIMUM_RETRY_SECONDS

        def accepted(seconds_ago):
            return AcceptedCall("pca_1", "sr_1", "req-1", {"status": "/requests/req-1"}, {}, False,
                                utcnow() - timedelta(seconds=seconds_ago))

        for label, seconds_ago, credential, answer, expected in (
            ("platform suggests longer than is left", 90, b"key", CollectPending(30), (MINIMUM_RETRY_SECONDS, 10)),
            ("almost at the limit", 99.8, b"key", CollectPending(30), (MINIMUM_RETRY_SECONDS, MINIMUM_RETRY_SECONDS)),
            ("plenty left", 0, b"key", CollectPending(30), (30, 30)),
            ("no key", 90, None, None, (MINIMUM_RETRY_SECONDS, 10)),
        ):
            with self.subTest(label):
                platform = FakePlatform(single_wait_seconds=0, total_wait_seconds=100,
                                        collect=[answer] if answer else [])
                with pytest.raises(StillWaiting) as waiting:
                    asyncio.run(deferred_call.collect(platform, accepted(seconds_ago), credential))
                low, high = expected
                assert low <= waiting.value.retry_after <= high

    def _waiting_in_retry_wait(self):
        """A waiting item whose Job the real Worker handler deferred (``retry_wait``, ``waiting_on_provider``)."""
        from app.worker_runtime import WorkerRuntime
        job_id, item_id = self._queued_item()
        owner = "deferred-image-worker"
        with tenant_session(self.context) as session:
            job = session.get(JobRecord, job_id)
            job.attempt, job.state, job.lease_owner = job.attempt + 1, "leased", owner
            job.lease_expires_at = utcnow() + timedelta(minutes=5)
            claimed = ClaimedJob(job.id, job.type, job.payload_json, job.attempt, job.max_attempts, owner,
                                 _frozen_system_context(job))
        platform = FakePlatform(single_wait_seconds=0, collect=[CollectPending(5)])
        with patch("app.generation.paid_execution.get_provider", return_value=platform):
            asyncio.run(WorkerRuntime(owner=owner)._generation_run_item(claimed))
        assert self._job(job_id).state == "retry_wait"
        return job_id, item_id, owner

    def _bump_epoch(self):
        """What the control plane does when a member's access changes; the test's own context follows."""
        from dataclasses import replace
        from app.adapters.persistence.database import platform_session
        from app.adapters.persistence.models import WorkspaceRecord
        from app.platform.runtime_role import entered_as
        with entered_as(None), platform_session() as session:   # the control plane, not the Worker
            workspace = session.get(WorkspaceRecord, self.context.workspace_id)
            workspace.authorization_epoch += 1
            epoch = workspace.authorization_epoch
        stale = self.context
        try:
            self.context = replace(stale, authorization_epoch=epoch)
        except Exception:
            self.context = replace(stale, authorization_epoch=epoch, identity_kind=None)
        return epoch

    def _run_and_operation(self, item_id):
        from app.platform.operations import get_operation
        with tenant_session(self.context) as session:
            run = session.get(GenerationRunRecord, session.get(RunItemRecord, item_id).generation_run_id)
            return run.status, get_operation(session, run.creation_operation_id).state

    def test_a_permission_change_while_waiting_ends_the_item_uncertain(self):
        # R14: the stale Job is failed without its handler; the accepted item and its reservation end uncertain.
        from app import legacy_operations
        from app.platform import jobs
        job_id, item_id, _ = self._waiting_in_retry_wait()
        epoch = self._bump_epoch()
        platform = FakePlatform(collect=[CollectFinished(PNG_4x5, REPORTED)])
        with patch("app.generation.paid_execution.get_provider", return_value=platform):
            jobs.recover_expired_jobs()
            job = self._job(job_id)
            assert (job.state, job.error_code) == ("failed", "authorization_epoch_stale")
            legacy_operations.fold_legacy_job(job_id, workspace_id=self.context.workspace_id,
                                              authorization_epoch=epoch)
        assert platform.submits == 0 and platform.collects == 0
        item = self._item(item_id)
        assert (item.state, item.error_summary) == ("uncertain", "provider_outcome_unknown")
        assert self._reservation(item_id).state == "uncertain"
        assert self._settlements(item_id) == []
        assert self._run_and_operation(item_id) == ("uncertain", "uncertain")
        # Folding again changes nothing.
        legacy_operations.fold_legacy_job(job_id, workspace_id=self.context.workspace_id, authorization_epoch=epoch)
        assert self._item(item_id).state == "uncertain"

    def test_a_permission_change_leaves_a_running_item_without_an_accepted_call_alone(self):
        from app import legacy_operations
        from app.platform import jobs
        job_id, item_id = self._queued_item()
        with tenant_session(self.context) as session:
            _prepare(session, self.context, job_id, item_id)       # dispatch started, no request id kept
        epoch = self._bump_epoch()
        jobs.recover_expired_jobs()
        assert self._job(job_id).state == "failed"
        legacy_operations.fold_legacy_job(job_id, workspace_id=self.context.workspace_id, authorization_epoch=epoch)
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"

    def test_another_workspace_cannot_resolve_a_waiting_item(self):
        from app import legacy_operations
        from app.platform import jobs
        job_id, item_id, _ = self._waiting_in_retry_wait()
        epoch = self._bump_epoch()
        jobs.recover_expired_jobs()
        other = self._make_context()
        assert legacy_operations.fold_legacy_job(job_id, workspace_id=other.workspace_id,
                                                 authorization_epoch=other.authorization_epoch) is None
        with tenant_session(other) as session:
            job = session.get(JobRecord, job_id)
            assert job is None or job.workspace_id != other.workspace_id
            from app.legacy_operations import _resolve_run_item
            stale_job = JobRecord(id=job_id, workspace_id=other.workspace_id, type="generation.run_item",
                                  state="failed", operation_id="op_x", resource_id=item_id,
                                  payload_json={"run_item_id": item_id})
            assert _resolve_run_item(session, other, stale_job) is None
        assert self._item(item_id).state == "running"
        assert self._reservation(item_id).state == "reserved"
        legacy_operations.fold_legacy_job(job_id, workspace_id=self.context.workspace_id, authorization_epoch=epoch)
        assert self._item(item_id).state == "uncertain"

    def test_a_permission_change_during_the_wait_inside_the_handler(self):
        # The epoch moves while the Worker is inside ``collect``: the handler cannot write under its old
        # epoch, the Job's lease runs out, the dispatcher fails it as stale and the fold ends the item.
        from app import legacy_operations
        from app.platform import jobs
        from app.worker_runtime import WorkerRuntime
        job_id, item_id = self._queued_item()
        owner = "deferred-image-worker"
        with tenant_session(self.context) as session:
            job = session.get(JobRecord, job_id)
            job.attempt, job.state, job.lease_owner = job.attempt + 1, "leased", owner
            job.lease_expires_at = utcnow() + timedelta(minutes=5)
            claimed = ClaimedJob(job.id, job.type, job.payload_json, job.attempt, job.max_attempts, owner,
                                 _frozen_system_context(job))
        epochs = []

        class EpochMovesWhileWaiting(FakePlatform):
            async def collect(inner, handle, credential):
                epochs.append(self._bump_epoch())
                return await super().collect(handle, credential)

        platform = EpochMovesWhileWaiting(collect=[CollectFinished(PNG_4x5, REPORTED)])
        with patch("app.generation.paid_execution.get_provider", return_value=platform):
            try:
                asyncio.run(WorkerRuntime(owner=owner)._generation_run_item(claimed))
            except Exception as exc:  # what escapes the handler is recorded below
                escaped = type(exc).__name__
            else:
                escaped = None
        assert platform.submits == 1 and platform.collects == 1
        self.handler_escaped = escaped
        assert self._item(item_id).state == "running"           # nothing could be written under the old epoch
        assert self._reservation(item_id).state == "reserved"
        assert self._versions(item_id) == []
        # The lease runs out; the dispatcher fails the stale Job and the fold resolves the item.
        from app.adapters.persistence.database import platform_session
        with platform_session() as session:
            session.get(JobRecord, job_id).lease_expires_at = utcnow() - timedelta(seconds=1)
        jobs.recover_expired_jobs()
        job = self._job(job_id)
        assert (job.state, job.error_code) == ("failed", "authorization_epoch_stale")
        legacy_operations.fold_legacy_job(job_id, workspace_id=self.context.workspace_id,
                                          authorization_epoch=epochs[-1])
        assert self._item(item_id).state == "uncertain"
        assert self._reservation(item_id).state == "uncertain"
        assert platform.submits == 1 and platform.collects == 1
        assert escaped == "TenantScopeError", escaped
