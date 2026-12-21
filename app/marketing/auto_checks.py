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

The order is used in the Worker, with the page closed. The transaction that stores an image's outcome queues one
``marketing.auto_check`` Job for the images that are out by then (``notify``), and the Job admits one ordinary check of
each (``run_admit``), which is then run and settled like any other. This is money spent with nobody watching
(subscription-entitlement-usage-cost-ownership.md §11, second exception), so the order is the whole of what it may do:

* an image is checked once, whoever asked for it: any check it has, a failed one too, is left as it is;
* never more checks than were ordered, and none at a higher price than was agreed to;
* none for a run the user cancelled, though an image the supplier was already making still comes out;
* every rule of a paid call still holds at that moment: the key, the entitlement, the spend limits.

An image whose check is refused stays as it was made, with why in the audit, and the user can still start its check.
Until the Job has ended that check is ``expected``, so the user is not offered to pay for it a second time.
"""
from __future__ import annotations

import logging
from decimal import Decimal

from sqlalchemy import select

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import GenerationRunRecord, JobRecord, ResolutionPreviewRecord, new_id
from app.generation.models import GenerationRunCommandRecord, RunItemAssetVersionBindingRecord, RunItemRecord
from app.generation.run_queries import get_run
from app.generation.selection import SelectionError, check_budget, check_guardrail
from app.generation.submission import submit_generation
from app.platform.audit import append_event
from app.platform.idempotency import hash_idempotency_key
from app.platform.jobs import enqueue_in_session
from app.platform.operations import JOB_TERMINAL_STATES
from app.platform.runtime_role import WORKER_ROLE, runs_as
from . import ideas, ideas_checks, service
from .ai_qc_models import MarketingAIQCRecord
from .first_batch import _admission_errors, _code, check_unit, money
from .models import MarketingImageCheckOrderRecord

logger = logging.getLogger(__name__)

QUOTE_VERSION = "ideas-image-v1"
JOB_TYPE = "marketing.auto_check"
#: The run item states of an image that is out: one its generation checks stopped (``failed``) is not.
OUT = ("succeeded", "reused")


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
    # The project before the spend limits, as ``run_admit`` and every other admission on these ideas lock them: the
    # submission locks the limits, and the order's foreign key needs the project afterwards. The other way round, this
    # and an admission for an image made before would each wait for the other, and PostgreSQL would abort one.
    ideas_checks._lock(session, ctx, row)
    quoted, checks = _quote_and_checks(session, ctx, row, preview_id)
    if quoted["quote_hash"] != quote_hash:
        raise service.MarketingError("image_quote_changed", "费用或检查安排变了。请看过新的最高费用再确认。", 409)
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


def notify(session, ctx, run) -> None:
    """Queue the admission of a run's ordered checks once an image of it is out, in the transaction that stored it.

    The same images queue one Job, a further image queues another. An error here is only logged: the image is paid
    for, and losing its automatic check must not undo it."""
    try:
        with session.begin_nested():
            order = order_of(session, ctx, run.id)
            images = _images_out(session, ctx, [run.id]) if order is not None else ()
            if images:
                enqueue_in_session(session, context=ctx, job_type=JOB_TYPE, payload={"order_id": order.id},
                                   idempotency_key=f"auto_check:{order.id}:{service.digest(sorted(images))}",
                                   resource_type="generation_run", resource_id=run.id)
    except Exception:
        logger.exception("marketing_auto_check_not_queued",
                         extra={"workspace_id": ctx.workspace_id, "generation_run_id": run.id})


@runs_as(WORKER_ROLE)
def run_admit(ctx, order_id: str) -> None:
    """The ``marketing.auto_check`` Job: admit one check of each image of the ordered run that is out.

    Each image is decided on its own. One that has a check is left alone, its check says what happened. One that
    cannot be checked now is recorded (``marketing.ideas_auto_check_skipped``), and that alone does not bring the Job
    back. An error of ours is raised once the other images are decided, for the Job's own retry.

    Every admission looks at all images of the run that are out. So in a run of several, an image refused before is
    decided again when another one's error makes this Job run again, or when a further image comes out and queues its
    own: it may be admitted then, within the same order, or is recorded once more."""
    fault = None
    with tenant_session(ctx) as session:
        order = session.scalar(select(MarketingImageCheckOrderRecord).where(
            MarketingImageCheckOrderRecord.workspace_id == ctx.workspace_id,
            MarketingImageCheckOrderRecord.id == order_id))
        if order is None:  # nobody here ordered anything
            return
        row = ideas.get_ideas_project(session, ctx, order.project_id)
        # Before reading what is checked: the check the user starts takes the same lock, so the later sees the earlier.
        ideas_checks._lock(session, ctx, row)
        images = _images_out(session, ctx, [order.generation_run_id])
        # Whoever started them: an order makes at most one check of an image, so it has made no more than these.
        checked = _checked(session, ctx, row.id, images)
        cancelled = bool(_cancelled(session, ctx, [order.generation_run_id]))
        for asset_version_id in sorted(images - checked):
            try:
                with session.begin_nested():
                    if cancelled:
                        raise service.MarketingError("run_cancelled", "这次出图已经取消，不再自动检查。", 409)
                    if len(checked) >= order.quantity:
                        raise service.MarketingError("check_order_used_up", "这次出图同意的检查次数已经用完。", 409)
                    ideas_checks.admit_for_order(session, ctx, row, order, [asset_version_id])
                checked.add(asset_version_id)
            except _admission_errors() as exc:
                skipped = {"order_id": order.id, "asset_version_id": asset_version_id, "code": _code(exc)}
                append_event(session, event_type="marketing.ideas_auto_check_skipped",
                             resource_type="marketing_project", resource_id=row.id, details=skipped)
                # In the message too: the Worker has no logging config, so ``extra`` alone would never be printed.
                fields = {"workspace_id": ctx.workspace_id, **skipped}
                logger.warning("marketing_auto_check_skipped: workspace=%(workspace_id)s order=%(order_id)s"
                               " asset_version=%(asset_version_id)s code=%(code)s", fields, extra=fields)
            except Exception as exc:
                fault = fault or exc
    if fault is not None:
        raise fault


def expected(session, ctx, project_id) -> set[str]:
    """The images of these ideas whose ordered check is on its way: out, not checked, their admission not ended.

    Once the admission has ended, however it did, the image either has a check or is the user's to check."""
    runs = _ordered(session, ctx, project_id)
    if not runs:
        return set()
    admitting = session.scalars(select(JobRecord.resource_id).where(
        JobRecord.workspace_id == ctx.workspace_id, JobRecord.type == JOB_TYPE, JobRecord.resource_id.in_(runs),
        JobRecord.state.not_in(JOB_TERMINAL_STATES))).all()
    if not admitting:
        return set()
    images = _images_out(session, ctx, admitting)
    return images - _checked(session, ctx, project_id, images)


def runs_with_check_ordered(session, ctx, project_id) -> set[str]:
    """The runs whose images still on the way need no check from the user: ordered, and not cancelled since, as what
    comes out of a cancelled run all the same is not checked on its order (``run_admit``)."""
    runs = _ordered(session, ctx, project_id)
    if not runs:
        return set()
    return runs - _cancelled(session, ctx, runs)


def _ordered(session, ctx, project_id) -> set[str]:
    """The generation runs of these ideas that carry a check order."""
    return set(session.scalars(select(MarketingImageCheckOrderRecord.generation_run_id).where(
        MarketingImageCheckOrderRecord.workspace_id == ctx.workspace_id,
        MarketingImageCheckOrderRecord.project_id == project_id)).all())


def _images_out(session, ctx, run_ids) -> set[str]:
    """The images these runs made. By what each run item is bound to: an edit that changed nothing is bound to the
    version it was made from, which another run produced and which may have been checked then."""
    return set(session.scalars(select(RunItemAssetVersionBindingRecord.asset_version_id)
        .join(RunItemRecord, (RunItemRecord.id == RunItemAssetVersionBindingRecord.run_item_id)
                             & (RunItemRecord.workspace_id == RunItemAssetVersionBindingRecord.workspace_id))
        .where(RunItemRecord.workspace_id == ctx.workspace_id, RunItemRecord.generation_run_id.in_(run_ids),
               RunItemRecord.state.in_(OUT))).all())


def _cancelled(session, ctx, run_ids) -> set[str]:
    """Those of these runs the user cancelled: by the command, as an image that still comes out overwrites the status."""
    return set(session.scalars(select(GenerationRunCommandRecord.generation_run_id).where(
        GenerationRunCommandRecord.workspace_id == ctx.workspace_id,
        GenerationRunCommandRecord.generation_run_id.in_(run_ids),
        GenerationRunCommandRecord.command_kind == "cancel")).all())


def _checked(session, ctx, project_id, images) -> set[str]:
    """Those of ``images`` that were ever checked as ads of these ideas, whatever became of the check."""
    return set(session.scalars(select(MarketingAIQCRecord.asset_version_id).where(
        MarketingAIQCRecord.workspace_id == ctx.workspace_id, MarketingAIQCRecord.project_id == project_id,
        MarketingAIQCRecord.asset_version_id.in_(images))).all())
