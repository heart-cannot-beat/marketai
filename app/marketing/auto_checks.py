"""The automatic check of an image made after a cost confirmation (#381;
``docs/superpowers/specs/2026-12-18-pass-is-check-design.md`` §5.8, ADR 0020 "补充").

An ad cannot be passed before its image was checked, and a check is a paid call. So that the user confirms one number
and the check needs no second click, the quote on an image button is the preview's own maximum plus one check for each
image, and confirming it makes the images and leaves a check order in the same transaction: the number the user agreed
to, and the only authority a check is later admitted on once the images are made. Nothing is reserved for the check
here (plan D6): image and check are reserved and settled each on its own, as in the first batch.

Whoever makes the images need not be who checks them, so an image may be possible when its check is not -- no key for
checks, or no room under a spend limit. Then the quote says why and leaves the check out of the number, the images are
made all the same, and nothing is ordered.

Images confirmed with ``submit_generation_run`` have no order: their number never included a check.
"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select

from app import config
from app.adapters.persistence.models import GenerationRunRecord, ResolutionPreviewRecord, new_id
from app.generation.run_queries import get_run
from app.generation.selection import SelectionError, check_budget, check_guardrail
from app.generation.submission import submit_generation
from app.platform.audit import append_event
from app.platform.idempotency import hash_idempotency_key
from . import ideas, service
from .first_batch import check_unit, money
from .models import MarketingImageCheckOrderRecord

QUOTE_VERSION = "ideas-image-v1"


def quote(session, ctx, row, preview_id: str) -> dict:
    """The ``IdeasImageQuote`` of a preview of these ideas: only a reading.

    It does not say whether the preview can still be submitted; the submission does, with its own codes."""
    return _quote_and_checks(session, ctx, row, preview_id)[0]


def _quote_and_checks(session, ctx, row, preview_id: str) -> tuple[dict, dict]:
    """The quote, and what it says about the checks in the order's own columns."""
    service.ensure_active(session, ctx)
    if not config.PASS_IS_CHECK_ENABLED:
        raise service.MarketingError("pass_is_check_off", "现在不能这样出图。请刷新页面后再试。", 409)
    preview = _preview(session, ctx, row, preview_id)
    images = preview.snapshot_json["recipe"]["selection"]["cost_quote"]
    image_maximum, quantity = Decimal(images["maximum_amount"]), images["quantity"]
    unit, checker = check_unit(session, ctx, preview.execution_mode)
    reason = checker["reason"]
    if reason is None and preview.execution_mode == "byok":
        try:
            # Separate calls: each check has to fit the limits of one call, everything together the Workspace's.
            check_budget(session, ctx, unit)
            check_guardrail(session, ctx, image_maximum + unit * quantity)
        except SelectionError as exc:
            reason, unit = exc.code, Decimal("0")
    checks = {"execution_mode": preview.execution_mode, "quantity": quantity, "provider": checker["provider"],
              "model": checker["model"], "unit_maximum": money(unit), "maximum_cost": money(unit * quantity)}
    total = money(image_maximum + unit * quantity)
    quoted = {"preview_id": preview.id, "quantity": quantity, "image_maximum_cost": images["maximum_amount"],
              "check_included": reason is None, "check_unavailable_reason": reason,
              "check_maximum_cost": checks["maximum_cost"], "maximum_cost": total, "currency": "USD"}
    quote_hash = service.digest([QUOTE_VERSION, preview.preview_hash, quoted, checks])
    return {**quoted, "quote_hash": quote_hash}, {**checks, "quote_hash": quote_hash}


def _preview(session, ctx, row, preview_id: str) -> ResolutionPreviewRecord:
    """The preview, when its frozen recipe makes an ad of these ideas; anything else is not found here."""
    preview = session.scalar(select(ResolutionPreviewRecord).where(
        ResolutionPreviewRecord.workspace_id == ctx.workspace_id, ResolutionPreviewRecord.id == preview_id))
    recipe = (preview.snapshot_json.get("recipe") or {}) if preview is not None else {}
    intent = (recipe.get("selection") or {}).get("marketing_intent") or {}
    if (intent.get("flow"), intent.get("project_id")) != (ideas.FLOW, row.id):
        raise service.MarketingError("preview_not_found", "找不到这个预览。", 404)
    return preview


def start(session, ctx, row, draft_revision: int, *, preview_id: str, preview_hash: str, quote_hash: str,
          idempotency_key: str) -> GenerationRunRecord:
    """Make the images of a preview under the quote the user saw, and order their checks when it included them.

    One transaction: no image without the order its number promised, no order without its images. The quote is made
    again first and refused when anything the user agreed to changed, also when a check became possible since. What
    the submission refuses comes through as it is. Only a member may confirm: it agrees to a cost."""
    if ctx.role not in ("owner", "member"):
        raise service.MarketingError("image_run_forbidden", "只有工作区成员可以确认出图的费用。", 403)
    quoted, checks = _quote_and_checks(session, ctx, row, preview_id)
    if quoted["quote_hash"] != quote_hash:
        raise service.MarketingError("image_quote_changed", "费用变了，或者新图能不能检查变了。请看过新的最高费用再确认。", 409)
    submitted = submit_generation(session, ctx, preview_id=preview_id, preview_hash=preview_hash,
                                  expected_draft_revision=draft_revision,
                                  idempotency_key=f"ideas-image:{hash_idempotency_key(idempotency_key)}")
    run = get_run(session, ctx, submitted["generation_run_id"])
    if quoted["check_included"]:
        order = MarketingImageCheckOrderRecord(id=new_id("mico"), workspace_id=ctx.workspace_id, project_id=row.id,
                                               generation_run_id=run.id, actor_id=ctx.initiator_id, **checks)
        session.add(order)
        session.flush()
        append_event(session, event_type="marketing.image_check_ordered", resource_type="marketing_project",
                     resource_id=row.id, details={"order_id": order.id, "generation_run_id": run.id,
                                                  "quantity": order.quantity, "maximum_cost": order.maximum_cost,
                                                  "image_maximum_cost": quoted["image_maximum_cost"],
                                                  "quote_hash": quote_hash})
    return run


def order_of(session, ctx, run_id: str) -> MarketingImageCheckOrderRecord | None:
    """The check order of a generation run, or ``None``: its images are not checked automatically."""
    return session.scalar(select(MarketingImageCheckOrderRecord).where(
        MarketingImageCheckOrderRecord.workspace_id == ctx.workspace_id,
        MarketingImageCheckOrderRecord.generation_run_id == run_id))


def started(session, ctx, run) -> dict:
    """The ``IdeasImageStarted`` of a run ``start`` made, the same however often it is asked for."""
    return {"operation_id": run.creation_operation_id, "generation_run_id": run.id,
            "checked": order_of(session, ctx, run.id) is not None}
