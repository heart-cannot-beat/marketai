"""Krea, an image platform that takes a job and delivers the picture later (#368).

``submit`` uploads the reference images (K2), then asks ``POST {KREA_BASE_URL}<model path>`` for one picture and
returns the platform's job id. ``collect`` asks ``GET {KREA_BASE_URL}/jobs/<id>`` for the outcome. Krea has no
idempotency key, so the main path never calls ``submit`` twice for one item; a lost answer is recovered only by
looking the job up.

References (K2). Krea takes links, not bytes: each reference is sent to ``POST /assets`` (multipart, one field
``file``, as it is: JPEG, PNG and WebP are not converted) and the answer's ``image_url`` is what the generate call
names. The link opens without a key, so it lives only in the generate request body, never in the handle, the
metadata, a diagnostic, an exception text or a log. Any upload problem is ``not_dispatched``: 401 is
``credential_rejected``, 402 ``quota_exhausted``, the rest ``krea_upload_failed``; no generate call follows.

How a submit answer is classified (K3). The body is exactly ``prompt``, ``aspect_ratio``, the tier's parameters and,
with references, ``image_urls`` (Krea rejects fields it does not know). ``not_dispatched`` only when Krea clearly
refused: 401 (``credential_rejected``), 402 (``quota_exhausted``: the API balance is empty, separate from the web
app's credits), any other 4xx (``krea_<status>``) except 408, 409 and 425. 200, 201 and 202 with a usable job id are
acceptance. Everything else (timeout, connection error, 5xx, a redirect, a 2xx without a usable job id, and
408, 409 or 425) is ``may_have_dispatched``. An aspect ratio the model does not list is refused before any request.

How a job answer is classified (K4). The queued and running states are pending. ``completed`` with a picture is
downloaded (without the key) and returned; without a picture it is ``krea_no_image`` with the charge unknown.
``failed`` and ``cancelled`` are failures the platform stated; Krea does not charge for them (not yet checked
against a bill). Anything else (401, 402, 403, 404, 5xx, a network problem, an unreadable answer, an unknown status,
a result link that is not https, a download that failed, is empty, is over 50 MB or is not an image) raises
``ProviderDispatchError``: not looked up this time. Krea reports neither the model nor a charge.

Exception messages are fixed English phrases and never ``str()`` of an httpx error: that text can hold a URL.
httpx's INFO log line for the result download is withheld by the filter ``private_log`` installs.
The result download follows no redirect: a link that redirected is answered with a non-200, so it is asked again
(never failed) until the 30-minute limit.
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass
from typing import Any

import httpx
from PIL import Image

from .. import config
from .adapter import ProviderCallRequest, ProviderCapabilities, ProviderDispatchError
from .base import InvalidReferenceError, reference_delivery_metadata, validated_reference_inputs
from .deferred import (CollectFailed, CollectFinished, CollectPending, DeferredImageProvider, SubmittedCall)
# Importing private_log installs the one log filter that withholds a private request's line (the result address).
from .private_log import private_request as _private

POLL_SECONDS = 3.0

FAILURE_UPLOAD = "krea_upload_failed"
API_TIMEOUT = 30.0
TRANSFER_TIMEOUT = 60.0
MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024
SAID_LIMIT = 300
ASSET_URL_LIMIT = 1024

# At most 100 characters: it is kept in ``provider_attempt_events.request_id`` (String(100)).
_JOB_ID = re.compile(r"[A-Za-z0-9_-]{1,100}")
_IDENTIFIER = re.compile(r"[A-Za-z0-9_]{1,64}")
_ADDRESS = re.compile(r"\S*://\S*")
_NETWORK_ERRORS = (httpx.HTTPError, httpx.InvalidURL, ValueError)
_PENDING = frozenset({"backlogged", "queued", "scheduled", "processing", "sampling", "intermediate-complete",
                      "finalizing"})
# Not documented as refusals and each leaves room for a job that exists: read as "may have been made".
_UNCLEAR_REFUSALS = frozenset({408, 409, 425})
_EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}


@dataclass(frozen=True)
class KreaModel:
    path: str                       # the submit address, after the base
    params: dict[str, dict]         # tier -> the parameters sent with every call of that tier
    aspect_ratios: frozenset[str]   # the ratios sent as they are; others are refused


MODELS: dict[str, KreaModel] = {
    "nano-banana-3": KreaModel("/generate/image/google/nano-banana-3",
                               {"1K": {"resolution": "1K"}, "2K": {"resolution": "2K"}},
                               frozenset({"1:1", "4:5", "9:16", "16:9"})),
}


def _refuse(certainty: str, message: str, code: str | None = None, diagnostics: dict | None = None
            ) -> ProviderDispatchError:
    return ProviderDispatchError(dispatch_certainty=certainty, message=message, error_code=code,
                                 diagnostics=diagnostics)


def _json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _error_of(body: Any) -> dict:
    """The error object: ``error`` when it is one, else the body itself (402 answers ``{"status", "message"}``)."""
    if not isinstance(body, dict):
        return {}
    error = body.get("error")
    return error if isinstance(error, dict) else body


def _diagnostics(status: int, body: Any) -> dict:
    code = _error_of(body).get("code")
    found: dict[str, Any] = {"http_status": status}
    if isinstance(code, str) and _IDENTIFIER.fullmatch(code):
        found["error_code"] = code
    return found


def _said(error: dict) -> str:
    message = error.get("message")
    if not isinstance(message, str):
        return ""
    return " ".join(_ADDRESS.sub(" ", message).split())[:SAID_LIMIT]


def _key(credential: memoryview | None, certainty: str = "not_dispatched") -> str:
    try:
        key = bytes(credential).decode() if credential is not None else ""
    except UnicodeDecodeError:
        key = ""
    # A header carries visible ASCII only; such a key could never authenticate.
    if not key or any(not 0x21 <= ord(ch) <= 0x7E for ch in key):
        raise _refuse(certainty, "no usable key for this platform", "credential_rejected")
    return key


def _picture(content: bytes) -> bytes:
    """The download if it decodes as an image; anything else (an error page, a cut-off file) is asked again."""
    try:
        with Image.open(io.BytesIO(content)) as image:
            image.load()
    except (OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError):
        raise _refuse("may_have_dispatched", "the picture download is not an image") from None
    return content


async def _download(client: httpx.AsyncClient, url: str) -> bytes:
    """The picture, fetched without the key. Anything but a full answer is a lookup problem, not a failure."""
    chunks: list[bytes] = []
    size = 0
    try:
        with _private():
            async with client.stream("GET", url, timeout=TRANSFER_TIMEOUT) as response:
                if response.status_code != 200:
                    raise _refuse("may_have_dispatched", "the picture could not be downloaded",
                                  diagnostics={"http_status": response.status_code})
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_DOWNLOAD_BYTES:
                        raise _refuse("may_have_dispatched", "the picture is larger than the limit")
                    chunks.append(chunk)
    except _NETWORK_ERRORS:
        raise _refuse("may_have_dispatched", "the picture could not be downloaded") from None
    if not size:
        raise _refuse("may_have_dispatched", "the picture download was empty")
    return b"".join(chunks)


async def _upload(client: httpx.AsyncClient, headers: dict, index: int, mime: str, content: bytes) -> str:
    """Put one reference on Krea's storage as it is and return the link to name it by."""
    failed = _refuse("not_dispatched", "a reference image could not be uploaded", FAILURE_UPLOAD)
    name = f"reference-{index}.{_EXTENSIONS.get(mime, 'bin')}"
    try:
        response = await client.post(f"{config.KREA_BASE_URL}/assets", headers=headers,
                                     files={"file": (name, content, mime)}, timeout=TRANSFER_TIMEOUT)
    except _NETWORK_ERRORS:
        raise failed from None
    if response.status_code in (401, 402):
        raise _refuse("not_dispatched", "the platform refused the upload",
                      "credential_rejected" if response.status_code == 401 else "quota_exhausted",
                      _diagnostics(response.status_code, _json(response)))
    body = _json(response)
    url = body.get("image_url") if isinstance(body, dict) else None
    if (response.status_code != 200 or not isinstance(url, str) or not url.startswith("https://")
            or len(url) > ASSET_URL_LIMIT):
        raise failed
    return url


class KreaProvider(DeferredImageProvider):
    name = "krea"
    label = "Krea"
    supports_ref = True
    models = list(MODELS)
    default_model = "nano-banana-3"
    single_wait_seconds = 0.0
    total_wait_seconds = 1800.0
    # Krea's concurrency limit is not published and is answered with 429 (not retried); 4 is a cautious start (#368 K6).
    max_in_flight = 4

    def __init__(self, transport: httpx.AsyncBaseTransport | None = None):
        self._transport = transport

    @property
    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(accepts_idempotency_key=False, supports_result_lookup_by_request_id=True)

    def available(self) -> bool:
        # Krea is used only with a key the workspace has bound; there is no key of the platform's own.
        return False

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=self._transport, trust_env=False, follow_redirects=False,
                                 timeout=API_TIMEOUT)

    # -- submit ------------------------------------------------------------------------------

    async def submit(self, request: ProviderCallRequest) -> SubmittedCall:
        key = _key(request.credential)
        if request.edit_operation is not None:
            raise _refuse("not_dispatched", "image tools are not offered by this platform", "unsupported_image_tool")
        model = MODELS.get(request.model)
        params = model.params.get(request.image_size) if model else None
        if model is None or params is None:
            raise _refuse("not_dispatched", "model or size is not offered by this platform", "unsupported_model")
        if request.aspect_ratio not in model.aspect_ratios:
            raise _refuse("not_dispatched", "the aspect ratio is not offered by this model",
                          "krea_aspect_ratio_unsupported")
        try:
            references = validated_reference_inputs(request.reference_inputs)
        except InvalidReferenceError:
            raise _refuse("not_dispatched", "invalid reference image", "invalid_reference") from None
        headers = {"Authorization": f"Bearer {key}"}
        async with self._client() as client:
            urls = [await _upload(client, headers, number, mime, content)
                    for number, (mime, content) in enumerate(references, 1)]
            body: dict[str, Any] = {"prompt": request.prompt, "aspect_ratio": request.aspect_ratio, **params}
            if urls:
                body["image_urls"] = urls
            try:
                response = await client.post(f"{config.KREA_BASE_URL}{model.path}", json=body,
                                             headers={**headers, "Accept": "application/json"})
            except _NETWORK_ERRORS:
                raise _refuse("may_have_dispatched", "the platform did not answer the request") from None
        return _accepted(response, reference_delivery_metadata(request.reference_inputs))

    # -- collect -----------------------------------------------------------------------------

    async def collect(self, handle: dict, credential: memoryview | None
                      ) -> CollectPending | CollectFinished | CollectFailed:
        key = _key(credential, certainty="may_have_dispatched")
        job_id = handle.get("job_id") if isinstance(handle, dict) else None
        if not isinstance(job_id, str) or not _JOB_ID.fullmatch(job_id):
            raise _refuse("may_have_dispatched", "the job id is not usable", "krea_bad_handle")
        async with self._client() as client:
            try:
                response = await client.get(f"{config.KREA_BASE_URL}/jobs/{job_id}",
                                            headers={"Authorization": f"Bearer {key}"})
            except _NETWORK_ERRORS:
                raise _refuse("may_have_dispatched", "the status request failed") from None
            body = _json(response)
            if response.status_code != 200 or not isinstance(body, dict):
                raise _refuse("may_have_dispatched", "the platform gave no usable status",
                              diagnostics={"http_status": response.status_code})
            status = body.get("status")
            urls = _urls(body)
            reported = {"model": None, "outputs": len(urls), "charge": None}
            if status in _PENDING:
                return CollectPending(retry_after=POLL_SECONDS)
            if status == "completed":
                if not urls:
                    return _failed("krea_no_image", "", "unknown", reported)
                if not isinstance(urls[0], str) or not urls[0].startswith("https://"):
                    raise _refuse("may_have_dispatched", "the picture address is not usable")
                return CollectFinished(output_bytes=_picture(await _download(client, urls[0])), reported=reported)
            if status == "failed":
                error = body.get("error") if isinstance(body.get("error"), dict) else {}
                code = error.get("code")
                code = code if isinstance(code, str) and _IDENTIFIER.fullmatch(code) else None
                return _failed(f"krea_{code}" if code else "krea_failed", _said(error), "none", reported)
            if status == "cancelled":
                return _failed("krea_cancelled", "", "none", reported)
            raise _refuse("may_have_dispatched", "the platform gave an unknown status")


def _failed(code: str, said: str, charge: str, reported: dict) -> CollectFailed:
    return CollectFailed(code=code, said=said, charge=charge, reported=reported)


def _urls(body: dict) -> list:
    """The result's links; empty when there is no result. A result that is not a list of links is unusable."""
    result = body.get("result")
    urls = result.get("urls") if isinstance(result, dict) else None
    if urls is None:
        return []
    if not isinstance(urls, list):
        raise _refuse("may_have_dispatched", "the result is not usable")
    return urls


def _accepted(response: httpx.Response, metadata: dict) -> SubmittedCall:
    status = response.status_code
    body = _json(response)
    if status in (200, 201, 202):
        job_id = body.get("job_id") if isinstance(body, dict) else None
        if not isinstance(job_id, str) or not _JOB_ID.fullmatch(job_id):
            raise _refuse("may_have_dispatched", "the platform accepted the job without a usable job id",
                          diagnostics={"http_status": status})
        return SubmittedCall(request_id=job_id, handle={"job_id": job_id}, metadata=metadata,
                             idempotency_key_accepted=False)
    diagnostics = _diagnostics(status, body)
    if status == 401:
        raise _refuse("not_dispatched", "the platform did not accept the key", "credential_rejected", diagnostics)
    if status == 402:
        raise _refuse("not_dispatched", "the platform's API balance is empty", "quota_exhausted", diagnostics)
    if 400 <= status < 500 and status not in _UNCLEAR_REFUSALS:
        raise _refuse("not_dispatched", "the platform refused the job", f"krea_{status}", diagnostics)
    raise _refuse("may_have_dispatched", "the platform did not clearly refuse or accept the job",
                  diagnostics=diagnostics)
