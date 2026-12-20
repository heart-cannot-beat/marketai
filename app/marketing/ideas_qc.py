"""Ad QC (#315, ADR 0020): the user passes an ads-first ad or rejects it with reasons. Records are append-only;
an ad's current state is its latest record, and an ad without one is unchecked.

With the pass-is-check switch on (#380) the latest record also decides whether an ad may leave: a rejected ad may
not (``rejected``), nor may an uploaded ad whose copy changed after it was passed (``pass_outdated``), nor one nobody
passed since passing is checking, unless it has a check before download of its own (``not_passed``). All are status
reasons of ``ideas_export.statuses``, so every gate that asks it follows."""
from __future__ import annotations

from typing import Literal

from sqlalchemy import select

from app import config
from app.adapters.persistence.models import new_id, utcnow
from app.platform.audit import append_event
from . import ideas, ideas_export, service
from .models import MarketingAdQcMarkRecord, MarketingProjectRecord

REASONS: tuple[str, ...] = ("product_wrong", "unsupported_claim", "text_wrong", "unusable", "other")
NOTE_MAX = 500


def record(session, ctx, row, asset_version_id: str, decision: Literal["passed", "rejected"],
           reasons: list[str], note: str) -> MarketingAdQcMarkRecord:
    """Append one decision on an ad of these ideas; the ad's current state becomes it."""
    service.ensure_active(session, ctx)
    if asset_version_id not in {version.id for version, _ in ideas.project_ads(session, ctx, row)}:
        raise service.MarketingError("ad_not_found", "这张广告不属于这些广告想法。", 404)
    hold(session, ctx, row)
    if decision == "passed":
        if ideas_export.ad_status(session, ctx, row, asset_version_id)["status"] == "needs_redo":
            raise service.MarketingError("ad_needs_redo", "这张广告需要重出，不能通过。", 409)
        reasons, note = [], ""
    else:
        reasons = list(dict.fromkeys(reasons))
        note = (note or "").strip()
        if not reasons:
            raise service.MarketingError("qc_reasons_required", "打回要选至少一个原因。", 422)
        if any(reason not in REASONS for reason in reasons):
            raise service.MarketingError("qc_reason_unknown", "不认识这个打回原因。", 422)
        if len(note) > NOTE_MAX:
            raise service.MarketingError("qc_note_too_long", f"说明最多 {NOTE_MAX} 个字。", 422)
        if "other" in reasons and not note:
            raise service.MarketingError("qc_note_required", "选了“其他”要写一句说明。", 422)
    return append_mark(session, ctx, row, asset_version_id, decision, reasons, note)


def hold(session, ctx, row) -> None:
    """Serialize marks on one project, as ``ideas.set_kept`` does, and read its facts and ideas as they are now, not
    as they were before a concurrent edit held the lock."""
    session.execute(select(MarketingProjectRecord.id).where(MarketingProjectRecord.workspace_id == ctx.workspace_id,
        MarketingProjectRecord.id == row.id).with_for_update())
    session.refresh(row)


def append_mark(session, ctx, row, asset_version_id: str, decision: Literal["passed", "rejected"], reasons=(), note="", *,
                mark_id: str | None = None, covers: dict | None = None,
                verification_id: str | None = None) -> MarketingAdQcMarkRecord:
    """Append one decision the caller has already judged, with its audit event.

    The last three are a pass that is also the check (#380, ``ideas_review.pass_ad``): its id, which its verification
    already names, what it saw (``covers_json``), and that verification, which the event then names. The old command
    gives none of them: its pass covers nothing."""
    mark = MarketingAdQcMarkRecord(id=mark_id or new_id("mqc"), workspace_id=ctx.workspace_id, project_id=row.id,
        asset_version_id=asset_version_id, decision=decision, reasons_json=list(reasons), note=note,
        actor_id=ctx.initiator_id or ctx.executor, covers_json=covers, created_at=utcnow())
    session.add(mark)
    append_event(session, event_type="marketing.ad_qc_recorded", resource_type="marketing_project", resource_id=row.id,
                 details={"asset_version_id": asset_version_id, "decision": decision, "reasons": list(reasons),
                          **({"verification_id": verification_id} if verification_id else {})})
    session.flush()
    return mark


def current(session, ctx, row) -> dict[str, MarketingAdQcMarkRecord]:
    """The latest record of each marked ad of this project (latest ``created_at``, then ``id``)."""
    marks = session.scalars(select(MarketingAdQcMarkRecord).where(
        MarketingAdQcMarkRecord.workspace_id == ctx.workspace_id, MarketingAdQcMarkRecord.project_id == row.id)
        .order_by(MarketingAdQcMarkRecord.created_at, MarketingAdQcMarkRecord.id)).all()
    return {mark.asset_version_id: mark for mark in marks}


def passed_ads(session, ctx, row) -> list[tuple]:
    """The ads whose current state is passed, oldest first, with image and recipe. Not filtered by export
    status: a round checks that when it starts (plan E3, E6)."""
    marks = current(session, ctx, row)
    return [(version, recipe) for version, recipe in ideas.project_ads(session, ctx, row)
            if marks.get(version.id) is not None and marks[version.id].decision == "passed"]


def assert_passed(session, ctx, row, asset_version_ids) -> None:
    """Every one of these ads' current state is passed (#340), or ``ads_not_passed`` naming the others in the
    order they were asked for: rejected and unchecked alike."""
    marks = current(session, ctx, row)
    refused = [asset_id for asset_id in asset_version_ids
               if marks.get(asset_id) is None or marks[asset_id].decision != "passed"]
    if refused:
        raise service.MarketingError("ads_not_passed", "只有通过质检的广告能下载：这些还没通过。", 409,
                                     params={"asset_version_ids": refused})


def qc_dict(session, ctx, row) -> dict:
    marks = current(session, ctx, row)
    ads, passed_claims = [], set()
    for version, recipe in ideas.project_ads(session, ctx, row):
        mark = marks.get(version.id)
        ads.append({"asset_version_id": version.id, "state": mark.decision if mark else "unchecked",
                    "reasons": list(mark.reasons_json) if mark else [], "note": mark.note if mark else "",
                    "actor_id": mark.actor_id if mark else None,
                    "recorded_at": mark.created_at.isoformat() if mark else None})
        if mark is not None and mark.decision == "passed":
            angle_id = (ideas.intent_of(recipe).get("combination") or {}).get("angle_id")
            if angle_id:
                passed_claims.add(angle_id)
    count = lambda state: sum(1 for ad in ads if ad["state"] == state)  # noqa: E731
    return {"project_id": row.id, "ads": ads, "passed_count": count("passed"), "rejected_count": count("rejected"),
            "unchecked_count": count("unchecked"), "passed_claim_count": len(passed_claims)}


def _copy_of_combination(combination) -> dict:
    return {key: str((combination or {}).get(key) or "") for key in ideas.COPY_KEYS}


def copy_of(row, recipe) -> dict:
    """The copy of the ad's place in the ideas now: its headline and body copy. A place the ideas no longer hold
    (redrafted away) falls back to the copy its image was made or placed with, which the recipe froze (#380)."""
    combination = (ideas.intent_of(recipe).get("combination") or {})
    for held in (row.ideas_json or {}).get("combinations", []):
        if held.get("id") == combination.get("id"):
            return _copy_of_combination(held)
    return _copy_of_combination(combination)


def copy_hash(copy: dict) -> str:
    return service.digest({key: copy.get(key, "") for key in ideas.COPY_KEYS})


def _copy_changed(row, recipe, mark) -> bool:
    """Whether an ad's copy is not the one the user passed. Only an uploaded ad's can be: a system-made image whose copy
    changed is redone instead (``ideas_changed``). A pass that covered no copy (the old command wrote none) is
    compared with the copy the image was placed with."""
    intent = ideas.intent_of(recipe)
    if "upload" not in intent:
        return False
    covered = (mark.covers_json or {}).get("copy_hash") or copy_hash(_copy_of_combination(intent.get("combination")))
    return copy_hash(copy_of(row, recipe)) != covered


def export_reasons(session, ctx, row, ads, verifications) -> dict[str, str]:
    """Why each of these ads may not leave because of its latest QC record: asset version id -> ``rejected`` (the
    latest record rejects it), ``pass_outdated`` (passed, but its copy changed since) or ``not_passed``: nobody passed
    it, or only with the old command, whose pass checks nothing, and none of these ideas' ``verifications`` is a check
    before download of its own. Without that last one an ad could leave because the user passed another on the same
    facts (design §2, §5.5). ``{}`` without a query while the switch is off, as today."""
    if not config.PASS_IS_CHECK_ENABLED:
        return {}
    marks, checks = current(session, ctx, row), ideas_export.before_download(verifications)
    reasons = {}
    for version, recipe in ads:
        mark = marks.get(version.id)
        if mark is not None and mark.decision == "rejected":
            reasons[version.id] = "rejected"
        elif mark is not None and _copy_changed(row, recipe, mark):
            reasons[version.id] = "pass_outdated"
        elif (mark is None or not mark.covers_json) and not ideas_export.checked_itself(
                checks, version, ideas.intent_of(recipe).get("cited_fact_ids") or []):
            reasons[version.id] = "not_passed"
    return reasons
