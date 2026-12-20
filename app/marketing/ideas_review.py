"""Passing an ad is checking it (#380; ``docs/superpowers/specs/2026-12-18-pass-is-check-design.md`` §5.2, §5.7).

The page says what a pass means before the user gives it: what the image and its copy say is true, and the product
is drawn right. So one pass appends two records in one command: the QC decision (``ideas_qc``) and the verification
that the check before download would have written (``ideas_export``), which names the pass it came from. The three
conditions of an exportable ad stay as they are (ADR 0018 §3); a pass is another way to meet them.

A pass counts for what the user saw: the copy and the check it was given on, kept in the mark (``covers_json``).
What passing cannot settle -- an image to make again, an ad without a usable check -- refuses the pass; a product
photo nobody checked does not, but keeps the ad a draft until the photo is checked, once for every ad that used it.
"""
from __future__ import annotations

from typing import Literal

from app import config
from app.adapters.persistence.models import new_id
from . import ideas_checks, ideas_export, ideas_qc, service
from .models import MarketingAdQcMarkRecord

#: The reasons a pass settles. A passed ad with one of them open is confirmed by passing it again (§5.7).
SETTLED_BY_PASS = frozenset({"facts_unverified", "appearance_unconfirmed", "findings_open", "pass_outdated"})

#: What a pass cannot settle, under the name the page explains it by; the first that holds is the one shown.
_BLOCKED_BY = (("needs_redo", ideas_export.REDO_REASONS),
               ("check_in_progress", {"check_in_progress", "image_check_in_progress"}),
               ("check_uncertain", {"check_uncertain"}), ("check_failed", {"check_failed"}),
               ("check_missing", {"check_missing"}), ("check_outdated", {"check_outdated"}))


def blocks_pass(reasons: list[dict]) -> str | None:
    """Why an ad with these status reasons cannot be passed, or ``None`` when it can.

    An unchecked photo and an earlier rejection do not block: the photo is checked on its own, and changing one's
    mind takes no step in between (design §5.3, §5.5)."""
    codes = {reason["code"] for reason in reasons}
    return next((name for name, blocking in _BLOCKED_BY if codes & blocking), None)


def pass_state(mark, reasons: list[dict]) -> Literal["none", "counts", "confirm_again", "rejected"]:
    """What an ad's latest QC record is worth now, given the ad's status reasons.

    ``confirm_again``: a pass, and something a pass settles is open -- it was given before passes were checks, or the
    copy or the facts changed since. A pass whose conditions another verification met counts as it is."""
    if mark is None:
        return "none"
    if mark.decision == "rejected":
        return "rejected"
    return "confirm_again" if any(reason["code"] in SETTLED_BY_PASS for reason in reasons) else "counts"


def pass_ad(session, ctx, row, asset_version_id: str, *, copy_hash: str, check_id: str) -> MarketingAdQcMarkRecord:
    """Record that the user passed this ad, and with it the check that makes it exportable; the pass.

    ``copy_hash`` and ``check_id``: the copy and the check on the page when the user passed. The verification lists
    everything the pass stood on: each fact the ad cites, also one checked before; the product's look, unless the ad
    was made with a product photo, which answers for it; every finding of its check. A pass that already counts is
    returned as it is. The project moves on one revision only when a fact is newly checked: passing several ads on the
    same facts needs no refresh in between, and passing while AI drafts does not disturb the draft."""
    service.ensure_active(session, ctx)
    if not config.PASS_IS_CHECK_ENABLED:
        raise service.MarketingError("pass_is_check_off", "现在不能这样通过广告。请刷新页面后再试。", 409)
    ads = ideas_export._ads(session, ctx, row, [asset_version_id])
    ideas_qc.hold(session, ctx, row)
    calls = ideas_checks.latest_by_asset(session, ctx, row.id)
    status = ideas_export.statuses(session, ctx, row, ads=[ads[asset_version_id]], calls=calls)[asset_version_id]
    blocked_by = blocks_pass(status["reasons"])
    if blocked_by:
        raise service.MarketingError("ad_not_passable", "这张广告现在还不能通过。请看它还差什么，处理好再点通过。", 409,
                                     params={"asset_version_id": asset_version_id, "blocked_by": blocked_by})
    _, recipe = ads[asset_version_id]
    call = calls[asset_version_id]
    if copy_hash != ideas_qc.copy_hash(ideas_qc.copy_of(row, recipe)) or check_id != call.id:
        raise service.MarketingError("ad_changed", "这张广告刚刚有变化。请看过最新的内容再点通过。", 409,
                                     params={"asset_version_id": asset_version_id})
    latest = ideas_qc.current(session, ctx, row).get(asset_version_id)
    if pass_state(latest, status["reasons"]) == "counts":
        return latest
    cited = [fact for fact in row.understanding_json["facts"] if fact["id"] in status["cited_fact_ids"]]
    newly_checked = any(fact.get("confirmation") != "confirmed" for fact in cited)
    document = ideas_export.checked_understanding(row, status["cited_fact_ids"]) if newly_checked else None
    findings = sorted(finding["check_id"] for finding in ideas_checks.projection(call)["findings"])
    mark_id = new_id("mqc")  # made first: the verification names the pass
    # A draft in progress and a product version that cannot be published are refused only while writing: the
    # savepoint takes back whatever was written before the refusal, whatever the caller does with the session.
    with session.begin_nested():
        if newly_checked:
            service.advance(session, ctx, row, row.revision, "verified", understanding_json=document)
        record = ideas_export.record_verification(session, ctx, row, facts=cited,
            appearance=[] if ideas_export._references(recipe) else [asset_version_id],
            findings=[{"asset_version_id": asset_version_id, "check_id": call.id, "finding_ids": findings}] if findings else [],
            qc_mark_id=mark_id)
        return ideas_qc.append_mark(session, ctx, row, asset_version_id, "passed", mark_id=mark_id,
                                    covers={"copy_hash": copy_hash, "check_id": check_id}, verification_id=record.id)
