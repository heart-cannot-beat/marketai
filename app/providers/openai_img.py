"""OpenAI GPT-Image 适配器：无参考图走 /images/generations，有参考图走 /images/edits。

OpenAI 明确拒绝（400、401、403、422）时，``error_code`` 说是哪一种拒绝（#309），和文字调用
（``openai_chat``）同一套说法：

* 401、403 → ``credential_rejected``：Key 不能出图（常见是组织还没通过图片模型的验证）；
* OpenAI 的 ``error.code`` 是 ``moderation_blocked`` 或 ``content_policy_violation`` →
  ``moderation_blocked``：安全检查拒了这次的照片或文字；
* ``billing_hard_limit_reached`` 或 ``insufficient_quota`` → ``quota_exhausted``；
* 其余 → ``openai_<状态码>``。

``diagnostics`` 留下 HTTP 状态和 OpenAI 自己的 ``error.code``、``error.type``、请求号，只要是短标识；
不留 OpenAI 的原话。429、5xx 仍是「可能已发出」，不分类，但同样留下 ``diagnostics``。
"""
from __future__ import annotations

import base64
import re
from pathlib import Path

import httpx

from .. import config
from .adapter import (
    ProviderCallRequest,
    ProviderCallResult,
    ProviderCapabilities,
    ProviderDispatchError,
)
from .base import ImageProvider, ProviderError, ProviderHTTPError, InvalidReferenceError, load_ref_b64_parts, GeneratedImage, reference_delivery_metadata

# GPT-Image 只有三档尺寸，按最近比例映射
_AR_SIZE = {"1:1": "1024x1024", "4:5": "1024x1536", "9:16": "1024x1536",
            "16:9": "1536x1024", "3:2": "1536x1024", "2:3": "1024x1536"}
_QUALITY = {"1K": "medium", "2K": "high", "4K": "high"}

#: OpenAI's own error codes and types that name a refusal the page can say in words (#309).
_MODERATION = frozenset({"moderation_blocked", "content_policy_violation"})
_QUOTA = frozenset({"billing_hard_limit_reached", "insufficient_quota"})
#: What of OpenAI's error is kept: short identifiers only, never free text.
_IDENTIFIER = re.compile(r"[a-z0-9][a-z0-9_.-]{0,63}")
# At most 100 characters: it is kept in ``provider_attempt_events.request_id`` (String(100)).
_REQUEST_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}")


class OpenAIImageRefusal(ProviderHTTPError):
    """OpenAI answered an image request with an error status; what it said about it, as identifiers."""

    def __init__(self, response: httpx.Response):
        super().__init__("OpenAI", response.status_code, response.text)
        try:
            error = response.json().get("error")
        except (ValueError, AttributeError):
            error = None
        error = error if isinstance(error, dict) else {}
        self.diagnostics = {"http_status": response.status_code}
        for key, value, pattern in (("error_code", error.get("code"), _IDENTIFIER),
                                    ("error_type", error.get("type"), _IDENTIFIER),
                                    ("request_id", response.headers.get("x-request-id"), _REQUEST_ID)):
            if isinstance(value, str) and pattern.fullmatch(value):
                self.diagnostics[key] = value

    @property
    def kind(self) -> str:
        """The refusal said as a code the interface knows; only meaningful when nothing was made."""
        said = {self.diagnostics.get("error_code"), self.diagnostics.get("error_type")}
        if self.status_code in (401, 403):
            return "credential_rejected"
        if said & _MODERATION:
            return "moderation_blocked"
        if said & _QUOTA:
            return "quota_exhausted"
        return f"openai_{self.status_code}"


class OpenAIImageProvider(ImageProvider):
    name = "openai"
    label = "OpenAI · GPT-Image"
    supports_ref = True
    models = config.OPENAI_IMAGE_MODELS
    default_model = config.OPENAI_IMAGE_MODEL

    @property
    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            accepts_idempotency_key=True,
            supports_result_lookup_by_request_id=False,
        )

    def available(self) -> bool:
        return bool(config.OPENAI_API_KEY)

    async def execute(self, request: ProviderCallRequest) -> ProviderCallResult:
        """Unified adapter entry point for ExternalCallCoordinator dispatch."""
        # Use BYOK credential when provided, falling back to config key.
        api_key = (
            bytes(request.credential).decode() if request.credential is not None
            else config.OPENAI_API_KEY
        )
        try:
            from app.generation.image_tools import validate_request, delivery_metadata
            validate_request(request, self.name)
            output = await self.generate(
                prompt=request.prompt,
                ref_images=list(request.reference_inputs),
                aspect_ratio=request.aspect_ratio,
                image_size=request.image_size,
                model=request.model,
                api_key=api_key,
                **({"edit_operation": request.edit_operation, "edit_mask": request.edit_mask} if request.edit_operation else {}),
            )
        except ProviderError as exc:
            certainty = ("not_dispatched" if isinstance(exc, InvalidReferenceError)
                         else exc.dispatch_certainty if isinstance(exc, ProviderHTTPError)
                         else "may_have_dispatched")
            refusal = exc if isinstance(exc, OpenAIImageRefusal) else None
            raise ProviderDispatchError(
                dispatch_certainty=certainty,
                message=str(exc),
                error_code=refusal.kind if refusal and certainty == "not_dispatched" else None,
                diagnostics=refusal.diagnostics if refusal else None,
            ) from exc
        except (httpx.TimeoutException, httpx.ConnectError, OSError) as exc:
            raise ProviderDispatchError(
                dispatch_certainty="may_have_dispatched",
                message=str(exc),
            ) from exc
        except Exception as exc:
            raise ProviderDispatchError(
                dispatch_certainty="may_have_dispatched",
                message=str(exc),
            ) from exc
        return ProviderCallResult(
            output_bytes=output,
            provider_request_id=getattr(output, "provider_request_id", None),
            idempotency_key_accepted=True,
            metadata={**reference_delivery_metadata(request.reference_inputs),
                **(delivery_metadata(request.edit_operation, request.edit_mask) if request.edit_operation else {})},
        )

    async def generate(self, prompt: str, ref_images: list[Path | bytes],
                       aspect_ratio: str, image_size: str, model: str,
                       api_key: str | None = None, *, edit_operation: str | None = None, edit_mask: bytes | None = None) -> bytes:
        size = _AR_SIZE.get(aspect_ratio, "1024x1024")
        quality = _QUALITY.get(image_size, "medium")
        effective_key = api_key if api_key is not None else config.OPENAI_API_KEY
        headers = {"Authorization": f"Bearer {effective_key}"}
        refs = load_ref_b64_parts(ref_images)

        async with httpx.AsyncClient(timeout=config.GEN_TIMEOUT) as client:
            if refs:
                files = [("image[]", (f"ref{i}.{mime.split('/')[-1]}", data, mime)) for i, (mime, data) in enumerate(refs)]
                form = {"model": model, "prompt": prompt, "size": size,
                        "quality": quality, "n": "1"}
                if model in ("gpt-image-1", "gpt-image-1.5"):
                    form["input_fidelity"] = "high"
                if edit_operation:
                    form["output_format"] = "png"
                if edit_operation == "remove_background":
                    form["background"] = "transparent"
                if edit_mask is not None:
                    files.append(("mask", ("mask.png", edit_mask, "image/png")))
                r = await client.post(f"{config.OPENAI_BASE_URL}/images/edits",
                                      headers=headers, data=form, files=files)
            else:
                payload = {"model": model, "prompt": prompt, "size": size, "quality": quality, "n": 1}
                r = await client.post(f"{config.OPENAI_BASE_URL}/images/generations",
                                      headers=headers, json=payload)

        if r.status_code != 200:
            raise OpenAIImageRefusal(r)
        data = r.json()
        try:
            item = data["data"][0]
        except (KeyError, IndexError):
            raise ProviderError(f"OpenAI 响应结构异常: {str(data)[:300]}")
        if item.get("b64_json"):
            return GeneratedImage(base64.b64decode(item["b64_json"]), r.headers.get("x-request-id"))
        if item.get("url"):
            async with httpx.AsyncClient(timeout=60) as client:
                img = await client.get(item["url"])
                img.raise_for_status()
                return GeneratedImage(img.content, r.headers.get("x-request-id"))
        raise ProviderError("OpenAI 未返回图片数据")
