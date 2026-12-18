"""The main image path's second way to call a supplier: submit, record the request id, wait (#364).

``execute_run_item`` submits once, commits a ``provider_accepted`` event carrying the platform's
request id and lookup handle, and only then waits for the result. The Job of a selection recipe is
already enqueued requeue-safe (``app.platform.job_policy``), so nothing is written to the Job row here.

A run that has no picture within its wait raises ``StillWaiting``; the Worker defers the Job, and the
next run finds the ``AcceptedCall`` and only looks the result up again, never submitting a second time.
"""
from __future__ import annotations

import asyncio
import logging
import time
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import select

from app.adapters.persistence.models import utcnow
from app.entitlements.cost_models import ProviderCallAttemptRecord
from app.providers.adapter import ProviderCallResult, ProviderDispatchError
from app.providers.deferred import CollectFailed, CollectFinished, CollectPending, SubmittedCall

from .models import ProviderAttemptEventRecord, RunItemRecord
from .provider_attempt import append_event

logger = logging.getLogger(__name__)

ACCEPTED_EVENT = "provider_accepted"
#: Events that close an accepted call: the platform answered and the outcome was recorded.
ANSWERED_EVENTS = ("response_received", "failure_classified")
#: Without a usable key the result cannot be looked up; the Job asks again after this long.
NO_CREDENTIAL_RETRY_SECONDS = 60.0

#: A lookup that failed on our side (network, platform 5xx, download) is asked again after this long.
LOOKUP_ERROR_RETRY_SECONDS = 2.0
#: Never ask the platform more often than this, whatever it suggests.
MINIMUM_RETRY_SECONDS = 1.0


class StillWaiting(Exception):
    """The platform accepted the job but had no result within this run's wait."""

    def __init__(self, retry_after: float):
        self.retry_after = retry_after
        super().__init__(f"still waiting on the provider; ask again in {retry_after} seconds")


@dataclass(frozen=True)
class AcceptedCall:
    attempt_id: str
    reservation_id: str
    request_id: str
    handle: dict
    metadata: dict
    idempotency_key_accepted: bool
    accepted_at: datetime


def accepted_call(session, ctx, item_id: str) -> AcceptedCall | None:
    """The item's latest call if the platform accepted it and no outcome was recorded after that."""
    attempt = session.scalar(select(ProviderCallAttemptRecord).where(
        ProviderCallAttemptRecord.workspace_id == ctx.workspace_id,
        ProviderCallAttemptRecord.run_item_id == item_id,
    ).order_by(ProviderCallAttemptRecord.prepared_at.desc(), ProviderCallAttemptRecord.id.desc()).limit(1))
    if attempt is None:
        return None
    accepted = None
    for event in session.scalars(select(ProviderAttemptEventRecord).where(
            ProviderAttemptEventRecord.workspace_id == ctx.workspace_id,
            ProviderAttemptEventRecord.provider_call_attempt_id == attempt.id,
    ).order_by(ProviderAttemptEventRecord.sequence)).all():
        if event.event_type == ACCEPTED_EVENT:
            accepted = event
        elif accepted is not None and event.event_type in ANSWERED_EVENTS:
            return None
    if accepted is None:
        return None
    payload = accepted.payload_json
    return AcceptedCall(attempt_id=attempt.id, reservation_id=attempt.spend_reservation_id,
                        request_id=payload["request_id"], handle=dict(payload["handle"]),
                        metadata=dict(payload["metadata"]),
                        idempotency_key_accepted=bool(payload["idempotency_key_accepted"]),
                        accepted_at=datetime.fromisoformat(payload["accepted_at"]))


def past_total_wait(accepted: AcceptedCall, provider) -> bool:
    return utcnow() - accepted.accepted_at > timedelta(seconds=provider.total_wait_seconds)


def waited_seconds(accepted: AcceptedCall) -> float:
    return round(max(0.0, (utcnow() - accepted.accepted_at).total_seconds()), 3)


def credential_scope(session, ctx, provider_name: str, execution_mode: str, *, item_id: str):
    """The key for looking an accepted call up again; ``None`` inside when it can no longer be opened.

    The platform may already be charging for this picture, so a removed or unreadable key never fails
    the item or releases its reservation: the lookup waits, and past the total wait it is uncertain.
    A removed key is expected and silent; any other failure is logged (its type only, never the key)."""
    if execution_mode != "byok":
        return nullcontext(None)
    from app.entitlements.credential_protector import (CredentialEncryptionContext, CredentialProtector,
                                                       EncryptedEnvelope)
    from .selection import credential_binding
    try:
        binding = credential_binding(session, ctx, provider_name, include_secret=True)
        if not binding:
            return nullcontext(None)
        cred = binding[1]
        envelope = EncryptedEnvelope(cred.encrypted_secret, cred.encrypted_data_key, cred.nonce,
                                     cred.encryption_key_id, cred.encryption_algorithm, cred.aad_schema_version)
        enc_ctx = CredentialEncryptionContext(ctx.workspace_id, cred.id, cred.credential_key,
                                              cred.provider, cred.version_no, cred.aad_schema_version)
        return CredentialProtector.local_only().open(envelope, enc_ctx)
    except Exception as exc:
        # Only the exception's type: its message could carry key material.
        logger.warning("deferred_lookup_key_unavailable: workspace=%s run_item=%s provider=%s error=%s",
                       ctx.workspace_id, item_id, provider_name, type(exc).__name__)
        return nullcontext(None)


def still_current(session, ctx, item_id: str, revision: int) -> RunItemRecord | None:
    """Lock the item and return it if nothing changed it since this run prepared; else ``None``.

    Two runs of the same Job can both fetch the picture (a lease expired while the first still
    waited). The first to store it changes the item; the other discards its copy and settles nothing."""
    item = session.scalar(select(RunItemRecord).where(
        RunItemRecord.workspace_id == ctx.workspace_id, RunItemRecord.id == item_id).with_for_update())
    return item if item is not None and item.revision == revision else None


def record_acceptance(session, ctx, *, attempt_id: str, submitted: SubmittedCall) -> None:
    """Append the ``provider_accepted`` event; the caller commits it before waiting."""
    append_event(session, workspace_id=ctx.workspace_id, provider_call_attempt_id=attempt_id,
                 event_type=ACCEPTED_EVENT,
                 payload={"request_id": submitted.request_id, "handle": submitted.handle,
                          "metadata": submitted.metadata,
                          "idempotency_key_accepted": submitted.idempotency_key_accepted,
                          "accepted_at": utcnow().isoformat()},
                 executor="worker", request_id=submitted.request_id)


def record_reported_charge(session, ctx, *, attempt_id: str, reported: dict) -> bool:
    """Append the platform's reported charge as ``usage_reported``, once per attempt; True only if appended.

    Two runs of the same Job can both fetch the outcome; the second finds the event and adds nothing.
    Under true database concurrency both could still append, and the two payloads are then identical."""
    if not reported.get("charge"):
        return False
    if session.scalar(select(ProviderAttemptEventRecord.id).where(
            ProviderAttemptEventRecord.workspace_id == ctx.workspace_id,
            ProviderAttemptEventRecord.provider_call_attempt_id == attempt_id,
            ProviderAttemptEventRecord.event_type == "usage_reported").limit(1)) is not None:
        return False
    append_event(session, workspace_id=ctx.workspace_id, provider_call_attempt_id=attempt_id,
                 event_type="usage_reported", payload={"usage": reported["charge"]}, executor="worker")
    return True


async def collect(provider, accepted: AcceptedCall, credential) -> CollectFinished | CollectFailed:
    """This run's wait for an accepted call; without a key nothing is asked and the Job waits."""
    if credential is None:
        raise StillWaiting(NO_CREDENTIAL_RETRY_SECONDS)
    return await wait_for(provider, accepted.handle, credential, seconds=provider.single_wait_seconds)


async def wait_for(provider, handle: dict, credential, *, seconds: float,
                   sleep=asyncio.sleep, clock=time.monotonic) -> CollectFinished | CollectFailed:
    """Ask ``provider.collect`` until the platform answers, for at most ``seconds``.

    A failed lookup is not an answer: it is asked again later and never changes the item."""
    deadline = clock() + seconds
    while True:
        try:
            outcome = await provider.collect(handle, credential)
        except ProviderDispatchError:
            outcome = CollectPending(LOOKUP_ERROR_RETRY_SECONDS)
        if not isinstance(outcome, CollectPending):
            return outcome
        retry_after = max(outcome.retry_after, MINIMUM_RETRY_SECONDS)
        if clock() + retry_after > deadline:
            raise StillWaiting(retry_after)
        await sleep(retry_after)


def as_result(request_id: str, metadata: dict, accepted: bool, finished: CollectFinished) -> ProviderCallResult:
    return ProviderCallResult(output_bytes=finished.output_bytes, provider_request_id=request_id,
                              idempotency_key_accepted=accepted, metadata=dict(metadata))
