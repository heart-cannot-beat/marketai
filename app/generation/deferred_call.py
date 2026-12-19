"""The main image path's second way to call a supplier: submit, record the request id, wait (#364).

``execute_run_item`` submits once, commits a ``provider_accepted`` event carrying the platform's
request id and lookup handle, and only then waits for the result. The Job of a selection recipe is
already enqueued requeue-safe (``app.platform.job_policy``), so nothing is written to the Job row here.

A run that has no picture within its wait raises ``StillWaiting``; the Worker defers the Job, and the
next run finds the ``AcceptedCall`` and only looks the result up again, never submitting a second time.

A platform that takes only so many images at once (``max_in_flight``, #366) is not sent more than that:
``wait_for_slot`` raises ``WaitingForSlot`` before anything of the image is started, the Worker defers the Job
the same way, and the image is submitted, once, when a place is free.
"""
from __future__ import annotations

import asyncio
import logging
import math
import time
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select, text

from app.adapters.persistence.models import GenerationRunRecord, utcnow
from app.entitlements.cost_models import ProviderCallAttemptRecord, SpendReservationRecord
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


#: How long an image past its platform's limit waits before it looks for a free place again.
SLOT_RETRY_SECONDS = 10.0


class StillWaiting(Exception):
    """The platform accepted the job but had no result within this run's wait.

    ``code`` and ``detail`` are what the deferred Job says it waits for (``jobs.defer``)."""
    code = "waiting_on_provider"
    detail = "在等平台出图"

    def __init__(self, retry_after: float):
        self.retry_after = retry_after
        super().__init__(f"still waiting on the provider; ask again in {retry_after} seconds")


class WaitingForSlot(StillWaiting):
    """The platform already has as many of this Workspace's images as it takes at once: this one was not started
    and stays queued (#366). Nothing was sent, reserved anew or recorded for it."""
    code = "waiting_for_platform_slot"
    detail = "在等平台空出位置"


class OutOfTime(Exception):
    """Past the total wait, the one last lookup brought no answer: the outcome is uncertain."""


def in_flight(session, ctx, provider: str) -> int:
    """This Workspace's images now with ``provider``: started, and neither answered nor given up as uncertain.

    A run item is ``running`` from the moment its call is prepared (just before it is submitted) until the
    platform's answer is recorded. Another Workspace's images never count, nor another supplier's."""
    return session.scalar(select(func.count()).select_from(RunItemRecord).join(
        GenerationRunRecord, (GenerationRunRecord.id == RunItemRecord.generation_run_id)
        & (GenerationRunRecord.workspace_id == ctx.workspace_id)).where(
        RunItemRecord.workspace_id == ctx.workspace_id, RunItemRecord.state == "running",
        GenerationRunRecord.provider == provider)) or 0


def wait_for_slot(session, ctx, provider: str, platform, *, lock: bool = False) -> None:
    """Raise ``WaitingForSlot`` when ``platform`` already has as many of this Workspace's images as it takes.

    With ``lock`` the count holds until this transaction ends: on PostgreSQL an advisory lock per Workspace and
    platform makes the Worker's lanes take their places one at a time, so the caller can mark its image running
    in the same transaction without two of them taking the last place. SQLite has a single writer."""
    limit = getattr(platform, "max_in_flight", None)
    # ``type(...) is int``: a test double answers any attribute with a truthy mock.
    if type(limit) is not int:
        return
    if lock and session.get_bind().dialect.name == "postgresql":
        import hashlib
        digest = hashlib.sha256(f"image_platform_slot:{ctx.workspace_id}:{provider}".encode()).digest()
        session.execute(text("SELECT pg_advisory_xact_lock(:key)"),
                        {"key": int.from_bytes(digest[:8], "big", signed=True)})
    if in_flight(session, ctx, provider) >= limit:
        raise WaitingForSlot(SLOT_RETRY_SECONDS)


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


def seconds_left(accepted: AcceptedCall, provider) -> float:
    return provider.total_wait_seconds - (utcnow() - accepted.accepted_at).total_seconds()


def reported_facts(reported) -> dict:
    """The platform's reported model and output count for an outcome event (design §5.13).

    Only those two, each only when the platform gave it; its charge is kept in ``usage_reported``."""
    if not isinstance(reported, dict):
        return {}
    facts = {key: reported[key] for key in ("model", "outputs") if reported.get(key) is not None}
    return {"reported": facts} if facts else {}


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
    if item is not None and item.revision == revision:
        return item
    logger.info("deferred_run_stood_aside: workspace=%s run_item=%s", ctx.workspace_id, item_id)
    return None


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

    Two runs of the same Job can both fetch the outcome; one that comes later finds the event and adds
    nothing. Two runs at the same moment can both find none: both then append to the same attempt, and
    the later insert collides with the earlier one on the attempt's event sequence. Any failure to append
    is contained in a savepoint and logged by type only: it never changes the picture's outcome."""
    if not isinstance(reported, dict) or not reported.get("charge"):
        return False
    try:
        with session.begin_nested():
            if session.scalar(select(ProviderAttemptEventRecord.id).where(
                    ProviderAttemptEventRecord.workspace_id == ctx.workspace_id,
                    ProviderAttemptEventRecord.provider_call_attempt_id == attempt_id,
                    ProviderAttemptEventRecord.event_type == "usage_reported").limit(1)) is not None:
                return False
            append_event(session, workspace_id=ctx.workspace_id, provider_call_attempt_id=attempt_id,
                         event_type="usage_reported", payload={"usage": reported["charge"]}, executor="worker")
            session.flush()
    except Exception as exc:  # noqa: BLE001 -- evidence of a charge never changes the picture's outcome
        logger.warning("deferred_reported_charge_not_recorded: workspace=%s attempt=%s error=%s",
                       ctx.workspace_id, attempt_id, type(exc).__name__)
        return False
    return True


def alert_if_above_maximum(session, ctx, *, job_id: str, item_id: str, reservation_id: str,
                           provider: str, model: str, reported: dict) -> None:
    """Warn operations when a newly recorded charge is above what this call reserved (D4).

    Only an alert: it never changes the item, and a failure to emit it is logged and swallowed."""
    try:
        usd = (reported.get("charge") or {}).get("usd")
        if usd is None:
            return
        reservation = session.get(SpendReservationRecord, reservation_id)
        maximum = reservation.maximum_provider_amount
        if Decimal(str(usd)) <= maximum:
            return
        from app.platform.ops_alerts import AlertCategory, Severity, emit
        emit(Severity.WARNING, AlertCategory.BUDGET, "generation charge above maximum",
             workspace_id=ctx.workspace_id, job_id=job_id,
             details={"provider": provider, "model": model, "run_item_id": item_id,
                      "reported_usd": str(usd), "maximum_usd": str(maximum)})
    except Exception as exc:  # noqa: BLE001 -- an alert never changes the picture's outcome
        logger.warning("generation_charge_alert_failed: workspace=%s run_item=%s error=%s",
                       ctx.workspace_id, item_id, type(exc).__name__)


def _zero_amount(charge) -> bool:
    if not isinstance(charge, dict) or not isinstance(charge.get("amount"), (str, int, float, Decimal)) \
            or isinstance(charge.get("amount"), bool):
        return False
    try:
        return Decimal(str(charge["amount"])) == 0
    except ArithmeticError:
        return False


def _nothing_charged(failed: CollectFailed) -> bool:
    """D5 and R15: only a consistent "charged nothing" releases the reservation.

    ``none`` with no reported charge, or a reported amount of zero; ``reported`` with an amount of zero.
    A contradictory, missing or unreadable answer, and ``unknown``, settle at the maximum."""
    reported = failed.reported if isinstance(failed.reported, dict) else {}
    charge = reported.get("charge")
    if failed.charge == "none":
        return charge is None or _zero_amount(charge)
    if failed.charge == "reported":
        return _zero_amount(charge)
    return False


def record_platform_failure(session, ctx, failed: CollectFailed, *, job_id: str, item_id: str,
                            prepared: dict, accepted: AcceptedCall) -> None:
    """The platform accepted the job and then answered that it failed: a terminal failure the user can redo.

    Settled by what the platform said it charged (D5): released only when it charged nothing, otherwise
    at the maximum, its reported charge kept as ``usage_reported``. A run that another run of the same Job
    got ahead of writes nothing."""
    from app.entitlements.usage import record_provider_call
    from .paid_execution import _settle, _sync_operation
    from .worker import _transition_item
    item = still_current(session, ctx, item_id, prepared["item_revision"])
    if item is None:
        return
    recipe = prepared["recipe"]
    attempt_id = prepared["attempt_id"]
    if record_reported_charge(session, ctx, attempt_id=attempt_id, reported=failed.reported):
        alert_if_above_maximum(session, ctx, job_id=job_id, item_id=item_id,
                               reservation_id=prepared["reservation_id"], provider=recipe["provider"],
                               model=recipe["model"], reported=failed.reported)
    append_event(session, workspace_id=ctx.workspace_id, provider_call_attempt_id=attempt_id,
                 event_type="failure_classified",
                 payload={"classification": "terminal", "code": "provider_reported_failure",
                          "provider": {"code": failed.code, "said": failed.said[:300]},
                          "waited_seconds": waited_seconds(accepted), **reported_facts(failed.reported)},
                 executor="worker", request_id=accepted.request_id)
    _transition_item(session, ctx, item, state="failed",
                     error_summary=f"provider_reported_failure: {failed.code}"[:1000])
    if recipe["execution_mode"] == "byok":
        reservation = session.get(SpendReservationRecord, prepared["reservation_id"])
        _settle(session, reservation, attempt_id, called=not _nothing_charged(failed))
    # The platform answered, so the call happened.
    record_provider_call(session, ctx, session.get(ProviderCallAttemptRecord, attempt_id), occurred_at=utcnow())
    _sync_operation(session, ctx, prepared["run_id"])


async def collect(provider, accepted: AcceptedCall, credential, *, final: bool = False
                  ) -> CollectFinished | CollectFailed:
    """This run's wait for an accepted call; without a key nothing is asked and the Job waits.

    ``final``: the total wait is over. One lookup, no sleep; no answer (or no key) is ``OutOfTime``.
    Otherwise a run that stops waiting defers the Job for at most the time left until the total wait,
    so the Job wakes at the limit instead of long after it (R19)."""
    if final:
        if credential is None:
            raise OutOfTime()
        outcome = await _lookup(provider, accepted.handle, credential)
        if isinstance(outcome, CollectPending):
            raise OutOfTime()
        return outcome
    try:
        if credential is None:
            raise StillWaiting(NO_CREDENTIAL_RETRY_SECONDS)
        return await wait_for(provider, accepted.handle, credential, seconds=provider.single_wait_seconds)
    except StillWaiting as waiting:
        capped = min(waiting.retry_after, max(seconds_left(accepted, provider), MINIMUM_RETRY_SECONDS))
        if capped == waiting.retry_after:
            raise
        raise StillWaiting(capped) from None


def _usable_delay(value) -> bool:
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and value >= 0)


async def _lookup(provider, handle: dict, credential) -> CollectPending | CollectFinished | CollectFailed:
    """One ``provider.collect``; a failed lookup (any error, or an answer that is none of the three) is pending.

    Logged by the error's type only: its message could carry the handle or key material."""
    try:
        outcome = await provider.collect(handle, credential)
    except Exception as exc:  # noqa: BLE001 -- R16: every lookup error is asked again later
        logger.warning("deferred_lookup_failed: provider=%s error=%s",
                       getattr(provider, "name", "?"), type(exc).__name__)
        return CollectPending(LOOKUP_ERROR_RETRY_SECONDS)
    if isinstance(outcome, (CollectFinished, CollectFailed)):
        return outcome
    if isinstance(outcome, CollectPending):
        return outcome if _usable_delay(outcome.retry_after) else CollectPending(LOOKUP_ERROR_RETRY_SECONDS)
    logger.warning("deferred_lookup_failed: provider=%s answer=%s",
                   getattr(provider, "name", "?"), type(outcome).__name__)
    return CollectPending(LOOKUP_ERROR_RETRY_SECONDS)


async def wait_for(provider, handle: dict, credential, *, seconds: float,
                   sleep=asyncio.sleep, clock=time.monotonic) -> CollectFinished | CollectFailed:
    """Ask ``provider.collect`` until the platform answers, for at most ``seconds``.

    A failed lookup is not an answer: it is asked again later and never changes the item."""
    deadline = clock() + seconds
    while True:
        outcome = await _lookup(provider, handle, credential)
        if not isinstance(outcome, CollectPending):
            return outcome
        retry_after = max(outcome.retry_after, MINIMUM_RETRY_SECONDS)
        if clock() + retry_after > deadline:
            raise StillWaiting(retry_after)
        await sleep(retry_after)


def as_result(request_id: str, metadata: dict, accepted: bool, finished: CollectFinished) -> ProviderCallResult:
    return ProviderCallResult(output_bytes=finished.output_bytes, provider_request_id=request_id,
                              idempotency_key_accepted=accepted, metadata=dict(metadata))
