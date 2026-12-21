"""Is this AI provider key accepted, asked before it is saved (#192, ads-first S5).

OpenAI (Mage and Krea are below): ``GET {OPENAI_BASE_URL}/models`` lists the models a key can see. It calls no model,
uses no tokens and makes no image, so it is not a billed request. Its answer tells an accepted key from a refused one; it
cannot tell whether the key's organization may generate images (OpenAI checks organization verification on the
image request itself, which is billed), so such a key is accepted here and fails on its first image.

- ``200`` with a model list: ``valid``.
- ``401``: ``rejected`` / ``key_invalid`` (wrong or revoked key, no organization, IP not allowed).
- ``403``: ``rejected`` / ``access_denied`` (for example an unsupported country or region).
- ``429`` with a no-credit or spend-limit ``error.code``: ``rejected`` / ``quota_exhausted``.
- Anything else (timeout, network error, rate limit, 5xx, an unreadable body): ``unavailable``, judged neither way.

Mage is always checked on save, whatever the request says (``ALWAYS_CHECKED``): ``GET {MAGE_BASE_URL}/account`` is a
free read, and Mage's API stays closed until the account has paid once, so a key that works for the account page can
still never make an image.

- ``200`` with ``gems.balance`` a number: ``valid``; any other ``200`` body: ``unavailable``.
- ``401``: ``rejected`` / ``key_invalid``; ``403``: ``rejected`` / ``access_denied``.
- ``402`` with ``error.code`` ``payment_required``: ``rejected`` / ``payment_required`` (never paid once).
- Anything else, including any other ``402``: ``unavailable``.

Krea is always checked on save too: ``GET {KREA_BASE_URL}/jobs?limit=1`` is a free read. Krea has no balance endpoint,
so the check cannot say whether the API balance (kept apart from the web app's credits) can pay for an image.

- ``200`` with a JSON body: ``valid``; a ``200`` that is not JSON: ``unavailable``.
- ``401``: ``rejected`` / ``key_invalid``; ``403``: ``rejected`` / ``access_denied``.
- Anything else (timeout, network error, ``429``, ``5xx``): ``unavailable``.

The key goes in the request header only. The check, its log line and its audit evidence keep the status and
the provider's error code, never the key or OpenAI's error text (a ``401`` text repeats part of the key).
"""
from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from typing import Any, Literal

import httpx

from app import config
from app.platform.audit import append_event

logger = logging.getLogger(__name__)

#: One event per check: on the stored version when the key was saved, on the credential key when it was not.
CHECK_EVENT = "credential.provider_key_checked"
CHECKED_PROVIDERS = frozenset({"openai", "mage", "krea"})
#: Providers whose key the server checks on every save, as it does for market-data keys.
ALWAYS_CHECKED = frozenset({"mage", "krea"})
TIMEOUT_SECONDS = 10
QUOTA_CODES = frozenset({"insufficient_quota", "credit_balance_exhausted", "organization_spend_limit_exceeded",
                         "project_spend_limit_exceeded", "organization_usage_limit_exceeded"})
_SAFE_CODE = re.compile(r"[a-z0-9_]{1,64}")

Outcome = Literal["valid", "rejected", "unavailable"]


@dataclass(frozen=True)
class ProviderKeyCheck:
    provider: str
    outcome: Outcome
    #: ``key_invalid``, ``access_denied``, ``quota_exhausted`` or ``payment_required`` when rejected; else ``None``.
    reason: str | None
    http_status: int | None
    elapsed_ms: int
    #: English, for logs and evidence; never shown in the interface.
    diagnostic: str


def checks_key(provider: str) -> bool:
    return provider in CHECKED_PROVIDERS


def always_checked(provider: str) -> bool:
    return provider in ALWAYS_CHECKED


async def check_key(provider: str, plaintext: bytes, *,
                    transport: httpx.AsyncBaseTransport | None = None) -> ProviderKeyCheck:
    """Ask ``provider`` whether it accepts a key that has not been stored yet."""
    if provider == "openai":
        check = await _check_openai(plaintext, transport)
    elif provider == "mage":
        check = await _check_mage(plaintext, transport)
    elif provider == "krea":
        check = await _check_krea(plaintext, transport)
    else:
        raise ValueError(f"no key check for provider {provider!r}")
    logger.info("provider key check: provider=%s outcome=%s reason=%s http_status=%s elapsed_ms=%s diagnostic=%s",
                check.provider, check.outcome, check.reason, check.http_status, check.elapsed_ms, check.diagnostic)
    return check


def _result(provider: str, outcome: Outcome, started: float, *, reason: str | None = None, status: int | None = None,
            diagnostic: str = "") -> ProviderKeyCheck:
    return ProviderKeyCheck(provider, outcome, reason, status, int((time.monotonic() - started) * 1000), diagnostic)


def _error_code(response: httpx.Response) -> str | None:
    try:
        body = response.json()
    except ValueError:
        return None
    error = body.get("error") if isinstance(body, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    return code if isinstance(code, str) and _SAFE_CODE.fullmatch(code) else None


def _header_key(plaintext: bytes) -> str | None:
    """The key as a header value, or ``None`` when no request header could carry it."""
    key = plaintext.decode("utf-8", errors="replace").strip()
    return key if key and all(0x21 <= ord(ch) <= 0x7E for ch in key) else None


async def _check_openai(plaintext: bytes, transport: httpx.AsyncBaseTransport | None) -> ProviderKeyCheck:
    started = time.monotonic()
    key = plaintext.decode("utf-8", errors="replace").strip()
    # A header carries visible ASCII only; such a key could never authenticate, so it is not sent at all.
    if not key or any(not 0x21 <= ord(ch) <= 0x7E for ch in key):
        return _result("openai", "rejected", started, reason="key_invalid",
                       diagnostic="key has characters a request header cannot carry")
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, trust_env=False, follow_redirects=False,
                                     transport=transport) as client:
            response = await client.get(f"{config.OPENAI_BASE_URL}/models",
                                        headers={"Authorization": f"Bearer {key}", "Accept": "application/json"})
    except httpx.TimeoutException:
        return _result("openai", "unavailable", started, diagnostic="models request timed out")
    except httpx.HTTPError as exc:
        return _result("openai", "unavailable", started, diagnostic=f"models request failed ({type(exc).__name__})")

    status = response.status_code
    code = _error_code(response) if status != 200 else None
    diagnostic = f"models answered {status}" + (f" ({code})" if code else "")
    if status == 200:
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict) and body.get("object") == "list" and isinstance(body.get("data"), list):
            return _result("openai", "valid", started, status=status, diagnostic="models answered a model list")
        return _result("openai", "unavailable", started, status=status, diagnostic="models body is not a model list")
    if status == 401:
        return _result("openai", "rejected", started, reason="key_invalid", status=status, diagnostic=diagnostic)
    if status == 403:
        return _result("openai", "rejected", started, reason="access_denied", status=status, diagnostic=diagnostic)
    if status == 429 and code in QUOTA_CODES:
        return _result("openai", "rejected", started, reason="quota_exhausted", status=status, diagnostic=diagnostic)
    return _result("openai", "unavailable", started, status=status, diagnostic=diagnostic)


async def _get_with_key(provider: str, url: str, key: str, started: float, transport: httpx.AsyncBaseTransport | None,
                        noun: str) -> httpx.Response | ProviderKeyCheck:
    """One free GET with the key in the header: the response, or the ``unavailable`` check when none came."""
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, trust_env=False, follow_redirects=False,
                                     transport=transport) as client:
            return await client.get(url, headers={"Authorization": f"Bearer {key}", "Accept": "application/json"})
    except httpx.TimeoutException:
        return _result(provider, "unavailable", started, diagnostic=f"{noun} request timed out")
    except httpx.HTTPError as exc:
        return _result(provider, "unavailable", started, diagnostic=f"{noun} request failed ({type(exc).__name__})")


async def _check_krea(plaintext: bytes, transport: httpx.AsyncBaseTransport | None) -> ProviderKeyCheck:
    started = time.monotonic()
    key = _header_key(plaintext)
    if key is None:
        return _result("krea", "rejected", started, reason="key_invalid",
                       diagnostic="key has characters a request header cannot carry")
    response = await _get_with_key("krea", f"{config.KREA_BASE_URL}/jobs?limit=1", key, started, transport, "jobs")
    if isinstance(response, ProviderKeyCheck):
        return response
    status = response.status_code
    diagnostic = f"jobs answered {status}"
    if status == 200:
        try:
            response.json()
        except ValueError:
            return _result("krea", "unavailable", started, status=status, diagnostic="jobs body is not JSON")
        return _result("krea", "valid", started, status=status, diagnostic="jobs answered a job list")
    if status == 401:
        return _result("krea", "rejected", started, reason="key_invalid", status=status, diagnostic=diagnostic)
    if status == 403:
        return _result("krea", "rejected", started, reason="access_denied", status=status, diagnostic=diagnostic)
    return _result("krea", "unavailable", started, status=status, diagnostic=diagnostic)


async def _check_mage(plaintext: bytes, transport: httpx.AsyncBaseTransport | None) -> ProviderKeyCheck:
    started = time.monotonic()
    key = _header_key(plaintext)
    if key is None:
        return _result("mage", "rejected", started, reason="key_invalid",
                       diagnostic="key has characters a request header cannot carry")
    response = await _get_with_key("mage", f"{config.MAGE_BASE_URL}/account", key, started, transport, "account")
    if isinstance(response, ProviderKeyCheck):
        return response

    status = response.status_code
    code = _error_code(response) if status != 200 else None
    diagnostic = f"account answered {status}" + (f" ({code})" if code else "")
    if status == 200:
        try:
            body = response.json()
        except ValueError:
            body = None
        gems = body.get("gems") if isinstance(body, dict) else None
        balance = gems.get("balance") if isinstance(gems, dict) else None
        if isinstance(balance, (int, float)) and not isinstance(balance, bool):
            return _result("mage", "valid", started, status=status, diagnostic="account answered a gem balance")
        return _result("mage", "unavailable", started, status=status, diagnostic="account body has no gem balance")
    if status == 401:
        return _result("mage", "rejected", started, reason="key_invalid", status=status, diagnostic=diagnostic)
    if status == 402 and code == "payment_required":
        return _result("mage", "rejected", started, reason="payment_required", status=status, diagnostic=diagnostic)
    if status == 403:
        return _result("mage", "rejected", started, reason="access_denied", status=status, diagnostic=diagnostic)
    return _result("mage", "unavailable", started, status=status, diagnostic=diagnostic)


def _details(check: ProviderKeyCheck) -> dict[str, Any]:
    return {"provider": check.provider, "outcome": check.outcome, "reason": check.reason,
            "http_status": check.http_status, "elapsed_ms": check.elapsed_ms, "diagnostic": check.diagnostic}


def record_check(session, check: ProviderKeyCheck, *, credential_version_id: str | None = None,
                 credential_key: str | None = None) -> None:
    """Append the evidence of one key check to the current transaction."""
    if credential_version_id is not None:
        resource_type, resource_id = "credential_version", credential_version_id
    else:
        resource_type, resource_id = "credential_key", credential_key or ""
    append_event(session, event_type=CHECK_EVENT, resource_type=resource_type, resource_id=resource_id,
                 details=_details(check))
