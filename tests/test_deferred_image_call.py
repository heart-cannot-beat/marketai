"""Suppliers that accept a job and deliver later: submit, record the request id, then collect.

Only a fake platform defined here is used; nothing reaches the network."""
from __future__ import annotations

import asyncio
import json
import logging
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
        if isinstance(answer, Exception):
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
        draft = self.client.post("/api/v1/generation/drafts", headers=self._headers(), json={
            "product_id": self.product, "provider": "openai", "model": config.OPENAI_IMAGE_MODEL,
            "execution_mode": "byok", "combination_strategy": {"mode": "single"},
            "selectors": {"prompt": "Acme Charge power bank on a desk"},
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

    def test_past_the_total_wait_the_item_is_uncertain(self):
        job_id, item_id = self._accepted_and_waiting()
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
