"""Suppliers that accept a job and deliver later: submit, record the request id, then collect.

Only a fake platform defined here is used; nothing reaches the network."""
from __future__ import annotations

import asyncio

import pytest

from app.providers.adapter import ProviderCallRequest
from app.providers.base import reference_delivery_metadata
from app.providers.deferred import DeferredImageProvider, SubmittedCall
from tests.support.library_fixtures import png_bytes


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
