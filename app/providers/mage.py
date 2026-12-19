"""Mage, an image platform that takes a job and delivers the picture later (#365).

``submit`` uploads the reference images, then asks ``POST {MAGE_BASE_URL}/<architecture>/generate`` for one
picture and returns the platform's request id. ``collect`` asks the status address for the outcome. The main path
never calls ``submit`` twice for one item: the idempotency key is the item id, which Mage remembers, but a resend
is not how a lost answer is recovered.

How a submit answer is classified (M5). ``not_dispatched`` only when Mage clearly refused, so nothing was made
and nothing is charged: 401 (``credential_rejected``), 402 (``mage_payment_required`` when the account has never
paid, else ``quota_exhausted``), 403/451 with ``content_blocked`` (``moderation_blocked``), any other 4xx
(``mage_<status>``) except 408, 409 and 425. A 200 or 202 with a usable request id is acceptance (200 is an
idempotent replay). A 5xx that still names a request id in ``error.request_id`` is acceptance too: the job exists,
so it is looked up, not lost. Everything else (timeout, connection error, a 5xx without an id, an unreadable body,
a redirect, and 408, 409 or 425, which Mage does not document and which do not say that nothing was made) is
``may_have_dispatched``. Upload problems are always ``not_dispatched``: the generate call was never sent. A
reference that cannot be re-encoded is refused as ``invalid_reference`` before any request.

The stored handle (M4) holds only ``status_url``. It must lie under ``{MAGE_BASE_URL}/requests/``: checked when
``submit`` keeps it and again before ``collect`` sends the key to it.

How a status answer is classified (M6). ``queued`` and ``in_progress`` are pending. ``completed`` with a picture is
downloaded (without the key) and returned; without a picture it is ``mage_no_image``. ``failed`` and ``cancelled``
are failures the platform stated. Anything else (401, 402, 404, 5xx, a network problem, an unreadable answer, an
unknown status, a picture that cannot be downloaded or does not open as an image) raises
``ProviderDispatchError``: not looked up this time.
The charge is ``gems_charged`` minus ``gems_refunded``, on success and failure alike.

Exception messages are fixed English phrases and never ``str()`` of an httpx error: that text can hold a URL,
and the caller keeps ``handle``, ``metadata``, error codes and ``said`` as evidence and logs exception types. No
key, signed upload address or result address may reach any of them. For the same reason httpx's own INFO log line
(which prints every URL it requests) is withheld for those two requests, and only those.
"""
from __future__ import annotations

import contextlib
import contextvars
import io
import logging
import re
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

import httpx
from PIL import Image

from .. import config
from .adapter import ProviderCallRequest, ProviderCapabilities, ProviderDispatchError
from .base import InvalidReferenceError, reference_delivery_metadata, validated_reference_inputs
from .deferred import (CollectFailed, CollectFinished, CollectPending, DeferredImageProvider, SubmittedCall)

# httpx logs "HTTP Request: <method> <full url>" at INFO. The signed upload address and the result address are
# secrets, so while one of those two requests is being sent its log line is withheld; every other line is kept.
_private_request = contextvars.ContextVar("mage_private_request", default=False)


@contextlib.contextmanager
def _private():
    token = _private_request.set(True)
    try:
        yield
    finally:
        _private_request.reset(token)


class _WithholdPrivateRequests(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return not _private_request.get()


#: The loggers that emit records for a request. A filter on a parent logger never sees a child's records, so
#: httpcore's own child loggers are named one by one.
FILTERED_LOGGERS = ("httpx", "httpcore.connection", "httpcore.http11", "httpcore.http2", "httpcore.proxy",
                    "httpcore.socks")
_FILTER = _WithholdPrivateRequests()


def install_log_filter() -> None:
    """Attach the one filter to each emitting logger; calling it again adds nothing. No level is changed."""
    for name in FILTERED_LOGGERS:
        logging.getLogger(name).addFilter(_FILTER)   # addFilter skips a filter already attached


install_log_filter()

POLL_SECONDS = 4.0

#: The refusals only Mage gives, each before anything is made: as codes the interface has words for (#366).
FAILURE_PAYMENT_REQUIRED = "mage_payment_required"
FAILURE_UPLOAD = "mage_upload_failed"
FAILURE_HANDLE_IN_PROMPT = "mage_handle_in_prompt"
API_TIMEOUT = 30.0
TRANSFER_TIMEOUT = 60.0
MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024
SAID_LIMIT = 300
HANDLE_LIMIT = 16

#: Short identifiers only: the part of Mage's error that is kept.
_IDENTIFIER = re.compile(r"[a-z0-9][a-z0-9_.-]{0,63}")
# At most 100 characters: it is kept in ``provider_attempt_events.request_id`` (String(100)).
_REQUEST_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}")
_ADDRESS = re.compile(r"\S*://\S*")
# "@" followed by a letter of any language: Mage reads it as a reference to one of its own accounts.
_HANDLE = re.compile(r"@[^\W\d_][\w-]*")
_NETWORK_ERRORS = (httpx.HTTPError, httpx.InvalidURL, ValueError)


@dataclass(frozen=True)
class MageModel:
    architecture: str               # the path segment of the submit address
    params: dict[str, dict]         # tier -> the parameters sent with every call of that tier


_RESOLUTIONS = {"1K": {"resolution": "1K"}, "2K": {"resolution": "2K"}}
MODELS: dict[str, MageModel] = {
    "mango-v4": MageModel("mango", {tier: dict(p) for tier, p in _RESOLUTIONS.items()}),
    # Web and image search each cost 20 more gems when on, so both stay off.
    "nano-banana-v3": MageModel("nano_banana_v2", {tier: {**p, "web_search": False, "image_search": False}
                                                   for tier, p in _RESOLUTIONS.items()}),
    "seedream-5.5": MageModel("seedream", {tier: dict(p) for tier, p in _RESOLUTIONS.items()}),
}


def unsupported_handle(prompt: str) -> str | None:
    """The first ``@name`` in the prompt (at most 16 characters), or None; Mage resolves such names itself."""
    found = _HANDLE.search(prompt)
    return found.group(0)[:HANDLE_LIMIT] if found else None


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
    error = body.get("error") if isinstance(body, dict) else None
    return error if isinstance(error, dict) else {}


def _identifier(value: Any, pattern: re.Pattern = _IDENTIFIER) -> str | None:
    return value if isinstance(value, str) and pattern.fullmatch(value) else None


def _diagnostics(status: int, error: dict) -> dict:
    found = {"http_status": status, "error_code": _identifier(error.get("code")),
             "request_id": _identifier(error.get("request_id"), _REQUEST_ID)}
    return {key: value for key, value in found.items() if value is not None}


def _status_address(request_id: str) -> str:
    return f"{config.MAGE_BASE_URL}/requests/{request_id}/status"


def _own_address(url: Any) -> str | None:
    """The address if it is under Mage's own ``/requests/``; the key is sent nowhere else."""
    if (isinstance(url, str) and len(url) <= 300 and url.startswith(f"{config.MAGE_BASE_URL}/requests/")
            and not any(ch in url for ch in "?# \t\r\n")):
        return url
    return None


def _gems(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    return None


def _charge(body: dict) -> dict | None:
    """What this call cost, in gems (1000 gems are one dollar); None when the billing cannot be read."""
    billing = body.get("billing")
    if not isinstance(billing, dict):
        return None
    charged = _gems(billing.get("gems_charged"))
    refunded = 0 if billing.get("gems_refunded") is None else _gems(billing.get("gems_refunded"))
    if charged is None or refunded is None:
        return None
    amount = max(0, charged - refunded)
    return {"unit": "gems", "amount": str(amount), "usd": format(Decimal(amount) / 1000, "f")}


def _reported(body: dict) -> dict:
    results = body.get("results")
    return {"model": _identifier(body.get("model_id")),
            "outputs": len(results) if isinstance(results, list) else 0, "charge": _charge(body)}


def _said(error: dict) -> str:
    message = error.get("message")
    if not isinstance(message, str):
        return ""
    return " ".join(_ADDRESS.sub(" ", message).split())[:SAID_LIMIT]


# What Pillow raises for bytes it cannot decode.
_IMAGE_ERRORS = (OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError)


def _as_png(content: bytes) -> bytes:
    """The platform takes JPEG and PNG only; WebP is re-encoded losslessly."""
    with Image.open(io.BytesIO(content)) as image:
        out = io.BytesIO()
        image.save(out, format="PNG")
        return out.getvalue()


def _sendable(mime: str, content: bytes) -> tuple[str, bytes]:
    """A reference as it will be uploaded. A file that verified but does not decode is refused here, before any
    request, rather than escaping as an unexpected error after something was sent."""
    if mime != "image/webp":
        return mime, content
    try:
        return "image/png", _as_png(content)
    except _IMAGE_ERRORS:
        raise _refuse("not_dispatched", "invalid reference image", "invalid_reference") from None


def _picture(content: bytes) -> bytes:
    """The download if it decodes as an image; anything else (an error page, a cut-off file) is asked again."""
    try:
        with Image.open(io.BytesIO(content)) as image:
            image.load()
    except _IMAGE_ERRORS:
        raise _refuse("may_have_dispatched", "the picture download is not an image") from None
    return content


class MageProvider(DeferredImageProvider):
    name = "mage"
    label = "Mage"
    supports_ref = True
    models = list(MODELS)
    default_model = "mango-v4"
    single_wait_seconds = 0.0
    total_wait_seconds = 1800.0
    # Mage takes 20 requests at once per account and answers 429 to the next (#365). 16 leaves room for the
    # customer's own use of Mage and for images whose outcome is uncertain and may still be running there (#366).
    max_in_flight = 16

    def __init__(self, transport: httpx.AsyncBaseTransport | None = None):
        self._transport = transport

    @property
    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(accepts_idempotency_key=True, supports_result_lookup_by_request_id=True)

    def available(self) -> bool:
        # Mage is used only with a key the workspace has bound; there is no key of the platform's own.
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
        if unsupported_handle(request.prompt) is not None:
            raise _refuse("not_dispatched", "the prompt names an account with @", FAILURE_HANDLE_IN_PROMPT)
        try:
            references = validated_reference_inputs(request.reference_inputs)
        except InvalidReferenceError:
            raise _refuse("not_dispatched", "invalid reference image", "invalid_reference") from None
        references = [_sendable(mime, content) for mime, content in references]
        headers = {"Authorization": f"Bearer {key}"}
        async with self._client() as client:
            urls = [await _upload(client, headers, mime, content) for mime, content in references]
            body: dict[str, Any] = {"model_id": request.model, "prompt": request.prompt,
                                    "aspect_ratio": request.aspect_ratio, **params}
            if urls:
                body["image"] = urls[0]
                if len(urls) > 1:
                    body["additional_images"] = urls[1:]
            try:
                response = await client.post(f"{config.MAGE_BASE_URL}/{model.architecture}/generate",
                                             json=body, headers={**headers, "Idempotency-Key": request.idempotency_key})
            except _NETWORK_ERRORS:
                raise _refuse("may_have_dispatched", "the platform did not answer the request") from None
        return _accepted(response, reference_delivery_metadata(request.reference_inputs))

    # -- collect -----------------------------------------------------------------------------

    async def collect(self, handle: dict, credential: memoryview | None
                      ) -> CollectPending | CollectFinished | CollectFailed:
        key = _key(credential, certainty="may_have_dispatched")
        address = _own_address(handle.get("status_url") if isinstance(handle, dict) else None)
        if address is None:
            raise _refuse("may_have_dispatched", "the status address is not the platform's own", "mage_bad_handle")
        async with self._client() as client:
            try:
                response = await client.get(address, headers={"Authorization": f"Bearer {key}"})
            except _NETWORK_ERRORS:
                raise _refuse("may_have_dispatched", "the status request failed") from None
            body = _json(response)
            if response.status_code != 200 or not isinstance(body, dict):
                raise _refuse("may_have_dispatched", "the platform gave no usable status",
                              diagnostics={"http_status": response.status_code})
            status = body.get("status")
            if status in ("queued", "in_progress"):
                return CollectPending(retry_after=POLL_SECONDS)
            if status == "completed":
                url = _result_url(body)
                if url is None:
                    return _failed("mage_no_image", "", body)
                return CollectFinished(output_bytes=_picture(await _download(client, url)), reported=_reported(body))
            if status == "failed":
                error = _error_of(body)
                code = _identifier(error.get("code"))
                return _failed(f"mage_{code}" if code else "mage_failed", _said(error), body)
            if status == "cancelled":
                return _failed("mage_cancelled", "", body)
            raise _refuse("may_have_dispatched", "the platform gave an unknown status")


def _failed(code: str, said: str, body: dict) -> CollectFailed:
    reported = _reported(body)
    return CollectFailed(code=code, said=said, charge="reported" if reported["charge"] else "unknown",
                         reported=reported)


def _key(credential: memoryview | None, certainty: str = "not_dispatched") -> str:
    try:
        key = bytes(credential).decode() if credential is not None else ""
    except UnicodeDecodeError:
        key = ""
    # A header carries visible ASCII only; such a key could never authenticate.
    if not key or any(not 0x21 <= ord(ch) <= 0x7E for ch in key):
        raise _refuse(certainty, "no usable key for this platform", "credential_rejected")
    return key


def _result_url(body: dict) -> str | None:
    """The picture's address; None when there is no picture; an unusable address is a lookup problem."""
    result = body.get("result")
    url = result.get("url") if isinstance(result, dict) else None
    if url is None or url == "":
        return None
    if not isinstance(url, str) or not url.startswith("https://"):
        raise _refuse("may_have_dispatched", "the picture address is not usable")
    return url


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


async def _upload(client: httpx.AsyncClient, headers: dict, mime: str, content: bytes) -> str:
    """Put one reference (already JPEG or PNG) on Mage's storage and return the address to name it by."""
    failed = _refuse("not_dispatched", "a reference image could not be uploaded", FAILURE_UPLOAD)
    try:
        response = await client.post(f"{config.MAGE_BASE_URL}/uploads", json={"content_type": mime},
                                     headers=headers)
    except _NETWORK_ERRORS:
        raise failed from None
    if response.status_code in (401, 402):
        error = _error_of(_json(response))
        raise _refuse("not_dispatched", "the platform refused the upload request",
                      _refusal_code(response.status_code, error.get("code")),
                      _diagnostics(response.status_code, error))
    ticket = _json(response)
    if response.status_code not in (200, 201) or not isinstance(ticket, dict):
        raise failed
    upload_url, url, required = ticket.get("upload_url"), ticket.get("url"), ticket.get("headers", {})
    if (not isinstance(upload_url, str) or not upload_url.startswith("https://")
            or not isinstance(url, str) or not url.startswith("https://")
            or ticket.get("method", "PUT") != "PUT"
            or not isinstance(required, dict)
            or not all(isinstance(k, str) and isinstance(v, str) for k, v in required.items())):
        raise failed
    try:
        # The ticket's headers exactly, and never the key: the address is signed storage, not Mage's API.
        with _private():
            put = await client.put(upload_url, content=content, headers=required, timeout=TRANSFER_TIMEOUT)
    except _NETWORK_ERRORS:
        raise failed from None
    if not 200 <= put.status_code < 300:
        raise failed
    return url


# Not among the refusals Mage documents, and each leaves room for a job that exists: a timeout while the job was
# being taken, a conflict with one in flight, a replay guard. Read as "may have been made", so the reservation is
# kept and nothing is submitted again; the wrong guess the other way would release it while Mage charges.
_UNCLEAR_REFUSALS = frozenset({408, 409, 425})


def _refusal_code(status: int, said: Any) -> str:
    """The refusal said as a code the interface knows; only meaningful when nothing was made."""
    if status == 401:
        return "credential_rejected"
    if status == 402:
        return FAILURE_PAYMENT_REQUIRED if said == "payment_required" else "quota_exhausted"
    if status in (403, 451) and said == "content_blocked":
        return "moderation_blocked"
    return f"mage_{status}"


def _accepted(response: httpx.Response, metadata: dict) -> SubmittedCall:
    status = response.status_code
    body = _json(response)
    error = _error_of(body)
    if status in (200, 202):
        request_id = _identifier(body.get("request_id") if isinstance(body, dict) else None, _REQUEST_ID)
        if request_id is None:
            raise _refuse("may_have_dispatched", "the platform accepted the job without a usable request id",
                          diagnostics={"http_status": status})
        address = _own_address(body.get("status_url")) or _status_address(request_id)
        return SubmittedCall(request_id=request_id, handle={"status_url": address}, metadata=metadata,
                             idempotency_key_accepted=True)
    diagnostics = _diagnostics(status, error)
    if 500 <= status < 600:
        request_id = _identifier(error.get("request_id"), _REQUEST_ID)
        if request_id is not None:
            # idempotency_key_accepted stays False on purpose: a 5xx does not prove Mage recorded the key.
            return SubmittedCall(request_id=request_id, handle={"status_url": _status_address(request_id)},
                                 metadata=metadata)
        raise _refuse("may_have_dispatched", "the platform failed while taking the job", diagnostics=diagnostics)
    if status in _UNCLEAR_REFUSALS:
        raise _refuse("may_have_dispatched", "the platform's refusal does not say whether a job exists",
                      diagnostics=diagnostics)
    if 400 <= status < 500:
        raise _refuse("not_dispatched", "the platform refused the job", _refusal_code(status, error.get("code")),
                      diagnostics)
    raise _refuse("may_have_dispatched", "the platform gave an unexpected answer", diagnostics=diagnostics)
