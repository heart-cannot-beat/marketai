"""An OpenAI image model the deployment offered once and no longer does (#311).

OpenAI shut down ``gpt-image-1.5`` on 2026-12-01. Work started before then froze it; ``offering(RETIRED)``
puts the deployment back as it was, so a test can start that work and then go on without it.
"""
from __future__ import annotations

from contextlib import ExitStack
from unittest.mock import patch

from app import config

RETIRED = "gpt-image-1.5"


def offering(model: str, *, chosen: bool = True) -> ExitStack:
    """The deployment offering ``model`` besides its current ones, and choosing it by default when ``chosen``."""
    from app.generation.capabilities import PLATFORM_ADAPTER_REGISTRY
    from app.providers.openai_img import OpenAIImageProvider
    models = PLATFORM_ADAPTER_REGISTRY["openai"]["models"]
    stack = ExitStack()
    stack.enter_context(patch.object(OpenAIImageProvider, "models", [*config.OPENAI_IMAGE_MODELS, model]))
    stack.enter_context(patch.dict(models, {model: {**models[config.OPENAI_IMAGE_MODEL], "display_name": model}}))
    if chosen:
        stack.enter_context(patch.object(config, "OPENAI_IMAGE_MODEL", model))
    return stack
