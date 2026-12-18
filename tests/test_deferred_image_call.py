"""Suppliers that accept a job and deliver later: submit, record the request id, then collect.

Only a fake platform defined here is used; nothing reaches the network."""
from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import config
from app.adapters.blob_store_local import LocalFileBlobStore
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import JobRecord, new_id, utcnow
from app.entitlements.cost_models import ProviderCallAttemptRecord, SpendGuardrailRecord, SpendReservationRecord
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.entitlements.models import EntitlementProjectionRecord
from app.generation.deferred_call import StillWaiting, wait_for
from app.generation.models import ProviderAttemptEventRecord, RunItemRecord
from app.generation.paid_execution import execute_run_item
from app.main import app
from app.platform.http_identity import request_tenant_context
from app.providers.adapter import ProviderCallRequest, ProviderDispatchError
from app.providers.base import reference_delivery_metadata
from app.providers.deferred import (CollectFinished, CollectPending, DeferredImageProvider,
                                    SubmittedCall)
from tests.support.library_fixtures import LibraryFixtures, png_bytes


PNG_4x5 = png_bytes((80, 100))


class FakePlatform(DeferredImageProvider):
    """A platform that answers from a script: ``collect`` returns the given answers in order."""

    name = "fake"
    label = "Fake platform"
    single_wait_seconds = 30.0
    total_wait_seconds = 600.0

    def __init__(self, collect=(), submit_error=None):
        self.answers = list(collect)
        self.submit_error = submit_error
        self.submits = 0
        self.collects = 0

    async def submit(self, request):
        self.submits += 1
        if self.submit_error is not None:
            raise self.submit_error
        return SubmittedCall(request_id="req-1", handle={"status": "/requests/req-1"},
                             metadata=reference_delivery_metadata(request.reference_inputs))

    async def collect(self, handle, credential):
        self.collects += 1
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
