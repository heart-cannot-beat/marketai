"""Image platforms that accept a job and deliver the picture later (#364).

Today's suppliers answer one HTTP call with the image (``execute``). A deferred platform is asked
twice: ``submit`` hands over the job and returns the platform's request id; ``collect`` asks for the
outcome until the platform says it finished or failed. The main image path records the request id
before it waits, so the job is never sent again: after a restart it is only looked up.

``submit`` raises ``ProviderDispatchError``: ``not_dispatched`` when the platform clearly refused the
job, ``may_have_dispatched`` otherwise. ``collect`` raises ``ProviderDispatchError`` for a network
problem, a platform 5xx or a failed image download; the caller treats that as "not looked up this
time" and asks again later. So it does with any other error, an answer that is none of the three types, and a
``retry_after`` that is not a finite non-negative number. Only an explicit answer from the platform is a
``CollectFinished`` or ``CollectFailed``.

Neither a key nor a signature goes into ``handle`` or ``metadata``: both are stored on the attempt's
``provider_accepted`` event.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .adapter import ProviderCallRequest, ProviderCallResult
from .base import ImageProvider


@dataclass(frozen=True)
class SubmittedCall:
    request_id: str                 # the platform's request id, never empty
    handle: dict                    # serialisable, no secret: what ``collect`` needs
    metadata: dict                  # at least the two keys of ``reference_delivery_metadata(...)``
    idempotency_key_accepted: bool = False


@dataclass(frozen=True)
class CollectPending:
    retry_after: float              # seconds the platform suggests before asking again


@dataclass(frozen=True)
class CollectFinished:
    output_bytes: bytes
    reported: dict                  # {"model", "outputs", "charge": {"unit", "amount", "usd"} | None}


@dataclass(frozen=True)
class CollectFailed:
    code: str                       # e.g. "mage_failed"
    said: str                       # the platform's own words, at most 300 characters, evidence only
    charge: Literal["none", "reported", "unknown"]
    reported: dict                  # same shape as ``CollectFinished.reported``


class DeferredImageProvider(ImageProvider):
    deferred: bool = True
    single_wait_seconds: float      # how long one run of the Job waits at most
    total_wait_seconds: float       # how long after acceptance to wait in all; past it the outcome is uncertain
    #: How many of one Workspace's images may be with the platform at once, sent and not yet answered (#366);
    #: ``None`` for no limit. Past it an image stays queued and is submitted later, once: it is never refused.
    max_in_flight: int | None = None

    async def execute(self, request: ProviderCallRequest) -> ProviderCallResult:
        raise NotImplementedError("a deferred platform is called through submit and collect")

    async def submit(self, request: ProviderCallRequest) -> SubmittedCall:
        raise NotImplementedError

    async def collect(self, handle: dict, credential: memoryview | None
                      ) -> CollectPending | CollectFinished | CollectFailed:
        raise NotImplementedError
