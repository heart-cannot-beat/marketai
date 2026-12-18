"""The main image path's second way to call a supplier: submit, record the request id, wait (#364).

``execute_run_item`` submits once, commits a ``provider_accepted`` event carrying the platform's
request id and lookup handle, and only then waits for the result. The Job of a selection recipe is
already enqueued requeue-safe (``app.platform.job_policy``), so nothing is written to the Job row here.
"""
from __future__ import annotations

import asyncio
import time

from app.adapters.persistence.models import utcnow
from app.providers.adapter import ProviderCallResult, ProviderDispatchError
from app.providers.deferred import CollectFailed, CollectFinished, CollectPending, SubmittedCall

from .provider_attempt import append_event

ACCEPTED_EVENT = "provider_accepted"

#: A lookup that failed on our side (network, platform 5xx, download) is asked again after this long.
LOOKUP_ERROR_RETRY_SECONDS = 2.0
#: Never ask the platform more often than this, whatever it suggests.
MINIMUM_RETRY_SECONDS = 1.0


class StillWaiting(Exception):
    """The platform accepted the job but had no result within this run's wait."""

    def __init__(self, retry_after: float):
        self.retry_after = retry_after
        super().__init__(f"still waiting on the provider; ask again in {retry_after} seconds")


def record_acceptance(session, ctx, *, attempt_id: str, submitted: SubmittedCall) -> None:
    """Append the ``provider_accepted`` event; the caller commits it before waiting."""
    append_event(session, workspace_id=ctx.workspace_id, provider_call_attempt_id=attempt_id,
                 event_type=ACCEPTED_EVENT,
                 payload={"request_id": submitted.request_id, "handle": submitted.handle,
                          "metadata": submitted.metadata,
                          "idempotency_key_accepted": submitted.idempotency_key_accepted,
                          "accepted_at": utcnow().isoformat()},
                 executor="worker", request_id=submitted.request_id)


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
