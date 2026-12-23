"""Controlled Mock for ``llm_chat``: deterministic answers, zero real cost.

The mock never leaves the process. It answers by ``semantic`` tag:

1. a fixture registered for the tag (:func:`register_llm_mock_fixture`) --
   a dict, or a callable of the resolved request returning a dict -- the
   way a caller (product intake, asset tagging, QC) ships a
   realistic example with its own schema;
2. otherwise an instance synthesized from the request's JSON schema
   (:func:`synthesize_from_schema`), so any caller works under Mock before
   it registers a fixture.

Either way the answer is validated against the request's schema exactly
like a real model's (a fixture that drifts from its schema fails loudly as
``mock_fixture_invalid`` instead of feeding a caller malformed data), the
usage it reports is a deterministic function of the request, and its cost
is a *simulated* amount only -- ``provider_amount`` is always zero and no
reservation exists for a mock call (contract §10.3).
"""
from __future__ import annotations

import copy
import hashlib
import json
from typing import Any, Callable, Mapping, Union

from app.providers import json_schema
from app.providers.adapter import (
    ProviderCapabilities,
    ProviderDispatchError,
    ProviderResult,
    ReportedCost,
)
from app.providers.llm_registry import (
    LLM_PRICE_RULE_VERSION,
    MOCK_PROVIDER,
    estimate_output_tokens,
    model_spec,
    usage_cost,
)
from app.providers.llm_types import LlmChatOutput, LlmOutputValidationError, ResolvedLlmChatRequest

MockFixture = Union[Mapping[str, Any], Callable[[ResolvedLlmChatRequest], Mapping[str, Any]]]

_FIXTURES: dict[str, MockFixture] = {}


def register_llm_mock_fixture(semantic: str, fixture: MockFixture) -> None:
    """Make the mock answer ``semantic`` requests with ``fixture``.

    Registering the same tag again replaces the fixture (tests and callers
    own their tags). The fixture must satisfy the schema its caller sends.
    """
    if not semantic:
        raise ValueError("a mock fixture needs a semantic tag")
    _FIXTURES[semantic] = fixture


def unregister_llm_mock_fixture(semantic: str) -> None:
    _FIXTURES.pop(semantic, None)


def registered_mock_semantics() -> tuple[str, ...]:
    return tuple(sorted(_FIXTURES))


# ---------------------------------------------------------------------------
# Example fixture (the pattern callers copy for their own semantic)
# ---------------------------------------------------------------------------

#: ``example.summary`` -- a generic "summarize what you were given" answer.
#: Callers copy this pattern: export the schema they send, register a
#: fixture that satisfies it, and the controlled mock answers their tag.
EXAMPLE_SUMMARY_SEMANTIC = "example.summary"
EXAMPLE_SUMMARY_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "highlights": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 6},
        "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        "language": {"type": "string", "enum": ["zh", "en"]},
    },
    "required": ["title", "highlights", "confidence", "language"],
    "additionalProperties": False,
}


def _example_summary(request: ResolvedLlmChatRequest) -> dict[str, Any]:
    user_text = next(
        (message.text for message in reversed(request.messages) if message.role == "user"), "",
    )
    title = (user_text.strip().splitlines() or ["(empty)"])[0][:60]
    return {
        "title": f"[mock] {title}",
        "highlights": [
            "Controlled Mock answer — not produced by a model",
            f"{len(request.images)} image(s) attached",
        ],
        "confidence": 0.5,
        "language": "en",
    }


register_llm_mock_fixture(EXAMPLE_SUMMARY_SEMANTIC, _example_summary)


# ---------------------------------------------------------------------------
# Schema synthesis
# ---------------------------------------------------------------------------


def synthesize_from_schema(schema: Mapping[str, Any], *, root: Mapping[str, Any] | None = None) -> Any:
    """The smallest deterministic instance satisfying ``schema`` (subset of
    ``app.providers.json_schema``): first enum/const value, ``minItems``
    copies of an item, every property of an object, bounds respected."""
    root = root if root is not None else schema
    if "$ref" in schema:
        node: Any = root
        for part in str(schema["$ref"])[2:].split("/"):
            node = node[part]
        return synthesize_from_schema(node, root=root)
    if "const" in schema:
        return copy.deepcopy(schema["const"])
    if schema.get("enum"):
        return copy.deepcopy(schema["enum"][0])
    if schema.get("anyOf"):
        return synthesize_from_schema(schema["anyOf"][0], root=root)
    declared = schema.get("type", "object")
    kind = next((name for name in declared if name != "null"), declared[0]) if isinstance(declared, list) else declared
    if kind == "object":
        properties = schema.get("properties") or {}
        return {name: synthesize_from_schema(sub, root=root) for name, sub in properties.items()}
    if kind == "array":
        items = schema.get("items") or {}
        count = int(schema.get("minItems", 1) or 0)
        if "maxItems" in schema:
            count = min(count, int(schema["maxItems"]))
        return [synthesize_from_schema(items, root=root) for _ in range(count)]
    if kind == "string":
        text = "mock"
        minimum = int(schema.get("minLength", 0) or 0)
        if len(text) < minimum:
            text = text + "x" * (minimum - len(text))
        if "maxLength" in schema:
            text = text[: int(schema["maxLength"])]
        return text
    if kind in ("integer", "number"):
        value: Any = schema.get("minimum", schema.get("exclusiveMinimum", 0))
        if "exclusiveMinimum" in schema and "minimum" not in schema:
            value = value + 1
        if "maximum" in schema and value > schema["maximum"]:
            value = schema["maximum"]
        return int(value) if kind == "integer" else value
    if kind == "boolean":
        return False
    return None


# ---------------------------------------------------------------------------
# Adapter
# ---------------------------------------------------------------------------


class MockLlmChatAdapter:
    """``ExternalCallAdapter[ResolvedLlmChatRequest, LlmChatOutput]`` that never calls out."""

    provider: str = MOCK_PROVIDER
    capabilities: ProviderCapabilities = ProviderCapabilities(
        # Deterministic: re-asking with the same request is always safe.
        accepts_idempotency_key=True,
        supports_result_lookup_by_request_id=False,
    )

    def __init__(self, fixtures: Mapping[str, MockFixture] | None = None) -> None:
        self._fixtures = fixtures

    async def execute(
        self,
        request: ResolvedLlmChatRequest,
        *,
        credential: memoryview | None,
        idempotency_key: str,
    ) -> ProviderResult[LlmChatOutput]:
        fixtures = self._fixtures if self._fixtures is not None else _FIXTURES
        fixture = fixtures.get(request.semantic)
        if fixture is None:
            data = synthesize_from_schema(request.json_schema)
        else:
            data = fixture(request) if callable(fixture) else copy.deepcopy(dict(fixture))
        errors = json_schema.validate(data, request.json_schema)
        if errors:
            raise ProviderDispatchError(
                dispatch_certainty="not_dispatched",
                message=(
                    f"mock fixture for {request.semantic!r} does not satisfy the request schema: "
                    + "; ".join(errors[:5])
                ),
                error_code="mock_fixture_invalid",
                retryable=False,
            )
        if request.output_validator is not None:
            try:
                request.output_validator(data)
            except LlmOutputValidationError as invalid:
                raise ProviderDispatchError(
                    dispatch_certainty="not_dispatched", message=invalid.detail,
                    error_code=invalid.code, retryable=False,
                ) from invalid
        content = json.dumps(data, sort_keys=True, ensure_ascii=False)
        usage = {
            "input_tokens": request.estimated_input_tokens,
            "cached_input_tokens": 0,
            "cache_write_input_tokens": 0,
            "output_tokens": min(estimate_output_tokens(content), request.max_output_tokens),
            "reasoning_tokens": 0,
        }
        response_digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
        output = LlmChatOutput(
            semantic=request.semantic,
            data=data,
            usage=usage,
            model_version=request.model,
            latency_ms=0,
            response_digest=response_digest,
            http_calls=0,
        )
        spec = model_spec(self.provider, request.model)
        return ProviderResult(
            output=output,
            provider_request_id=f"mock_{request.request_digest[:32]}",
            idempotency_key_accepted=True,
            reported_cost=ReportedCost(
                provider_amount=usage_cost(spec, {}),
                provider_currency="USD",
                price_rule_version=LLM_PRICE_RULE_VERSION,
                usage=usage,
                evidence={
                    "semantic": request.semantic,
                    "model_version": request.model,
                    "latency_ms": 0,
                    "http_calls": 0,
                    "request_digest": request.request_digest,
                    "response_digest": response_digest,
                    "image_sha256": [image.sha256 for image in request.images],
                    "mock_fixture": "registered" if fixture is not None else "schema_synthesized",
                    "output": data,
                },
                simulated_amount=usage_cost(spec, usage),
            ),
        )
