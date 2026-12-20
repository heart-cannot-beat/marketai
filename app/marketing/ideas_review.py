"""Passing an ad is checking it (#380; ``docs/superpowers/specs/2026-12-18-pass-is-check-design.md`` §5.2, §5.7).

The page says what a pass means before the user gives it: what the image and its copy say is true, and the product
is drawn right. So one pass appends two records in one command: the QC decision (``ideas_qc``) and the verification
that the check before download would have written (``ideas_export``), which names the pass it came from. The three
conditions of an exportable ad stay as they are (ADR 0018 §3); a pass is another way to meet them.

A pass counts for what the user saw: the copy and the check it was given on, kept in the mark (``covers_json``).
What passing cannot settle -- an image to make again, an ad without a usable check -- refuses the pass; a product
photo nobody checked does not, but keeps the ad a draft until the photo is checked, once for every ad that used it.

``review_dict`` is what the QC card shows before the user passes (§5.1): the copy, what the check found in plain words,
the facts the ad cites, and why it cannot be passed when it cannot.
"""
from __future__ import annotations

import re
from typing import Literal

from app import config
from app.adapters.persistence.models import new_id
from . import ideas, ideas_checks, ideas_export, ideas_qc, service
from .ideas_export import SETTLED_BY_PASS
from .models import MarketingAdQcMarkRecord

#: What a pass cannot settle, under the name the page explains it by; the first that holds is the one shown.
_BLOCKED_BY = (("needs_redo", ideas_export.REDO_REASONS),
               ("check_in_progress", {"check_in_progress", "image_check_in_progress"}),
               ("check_uncertain", {"check_uncertain"}), ("check_failed", {"check_failed"}),
               ("check_missing", {"check_missing"}), ("check_outdated", {"check_outdated"}))

#: The longest sentence of a check a card shows; a longer one is not the one line it has room for.
LINE_MAX = 120
#: What may end a sentence: 。！？ anywhere, or . ! ? before white space or the end ("2.4 GHz" goes on).
_END_MARK = re.compile(r"[。！？]|[.!?](?=\s|\Z)")
#: A common abbreviation at the end of a text: the full stop after it is its own.
_ABBREVIATION = re.compile(r"(?<![A-Za-z0-9])(?:vs|e\.g|i\.e|etc|approx|no|fig|inc|ltd|co|mr|mrs|ms|dr|st)\Z", re.IGNORECASE)
#: Names only the system uses, whatever the facts are: a snake_case word (``product_fidelity``), a number like #3.
_INTERNAL_NAME = re.compile(r"[A-Za-z0-9]_+[A-Za-z0-9]|#[0-9]")


def blocks_pass(reasons: list[dict]) -> str | None:
    """Why an ad with these status reasons cannot be passed, or ``None`` when it can.

    An unchecked photo and an earlier rejection do not block: the photo is checked on its own, and changing one's
    mind takes no step in between (design §5.3, §5.5)."""
    codes = {reason["code"] for reason in reasons}
    return next((name for name, blocking in _BLOCKED_BY if codes & blocking), None)


def pass_state(mark, reasons: list[dict]) -> Literal["none", "counts", "confirm_again", "rejected"]:
    """What an ad's latest QC record is worth now, given the ad's status reasons.

    ``confirm_again``: a pass, and something a pass settles is open -- it was given before passes were checks, or the
    copy or the facts changed since. One given before counts as it is when the ad has its own check before download."""
    if mark is None:
        return "none"
    if mark.decision == "rejected":
        return "rejected"
    return "confirm_again" if any(reason["code"] in SETTLED_BY_PASS for reason in reasons) else "counts"


def _cited_facts(row, status) -> list[dict]:
    """The facts the ad cites that the understanding still has, in its order, as they read now."""
    return [fact for fact in (row.understanding_json or {}).get("facts", []) if fact["id"] in status["cited_fact_ids"]]


def _checks_new(facts) -> bool:
    """Whether passing an ad on these facts checks one for the first time, and so moves the project on."""
    return any(fact.get("confirmation") != "confirmed" for fact in facts)


def _first_sentence(text: str) -> str:
    """The first sentence of ``text`` with its end mark; all of it when nothing ends one.

    A full stop before a word in lower case or a number ("vs. two", "approx. 40 A") or after a common abbreviation is
    inside a sentence: ending there would show half of it."""
    for mark in _END_MARK.finditer(text):
        following = text[mark.end():].lstrip()[:1]
        if mark.group() == "." and (following.islower() or following.isdigit() or _ABBREVIATION.search(text[:mark.start()])):
            continue
        return text[:mark.end()]
    return text


def plain_line(finding: dict, understanding: dict) -> str | None:
    """The first sentence of the check's reason for a finding, or ``None`` when a card cannot show it (plan D5).

    The model writes its reason for MarketAI, not for the user: it may name a check or cite a fact by its id, which
    mean nothing on the page. ``understanding`` is the one the check was given, so its ids are the ones it can name
    (a claim without a source keeps the id it had as a fact). Chinese runs on without spaces, so only a letter or a
    digit beside an id makes it another word. A line of marks alone says nothing."""
    rationale = (finding.get("rationale") or "").strip()
    if not rationale:
        return None
    line = _first_sentence(rationale)
    ids = [item["id"] for part in ("facts", "inferences", "unsupported_claims") for item in understanding.get(part) or []]
    if (len(line) > LINE_MAX or not any(char.isalnum() for char in line) or _INTERNAL_NAME.search(line)
            or any(re.search(f"(?<![A-Za-z0-9]){re.escape(name)}(?![A-Za-z0-9])", line) for name in ids)):
        return None
    return line


def review_dict(session, ctx, row) -> dict:
    """The ``IdeasReview`` of these ideas. Only a reading, also with the switch off.

    ``blocked_by`` says what ``pass_ad`` would refuse the ad for. ``check_id`` and the findings are the newest check's,
    and empty until it has a result: a pass is compared with that check, so an older one could not be passed on.
    ``check`` is the price of one check the user starts, read once for all of them (#381)."""
    ads = ideas.project_ads(session, ctx, row)
    calls = ideas_checks.latest_by_asset(session, ctx, row.id)
    statuses = ideas_export.statuses(session, ctx, row, ads=ads, calls=calls)
    marks = ideas_qc.current(session, ctx, row)
    drafting = service.open_call(session, ctx, row.id) is not None
    return {"project_id": row.id, "revision": row.revision, "check": ideas_checks.price_of_one(session, ctx), "ads": [
        _review_ad(row, version, recipe, statuses[version.id], marks.get(version.id), calls.get(version.id), drafting)
        for version, recipe in ads]}


def _review_ad(row, version, recipe, status, mark, call, drafting: bool) -> dict:
    """One ``IdeasReviewAd``, from the ad's status, latest QC record and newest check; ``drafting``: AI is at work."""
    copy, facts, reasons = ideas_qc.copy_of(row, recipe), _cited_facts(row, status), status["reasons"]
    blocked_by = blocks_pass(reasons)
    if blocked_by is None and drafting and _checks_new(facts):
        blocked_by = "planning_in_progress"
    check = ideas_checks.projection(call) if call is not None and call.state == "succeeded" else None
    findings = {"fail": [], "unknown": []}
    for finding in check["findings"] if check else []:
        findings[finding["status"]].append({
            "check_id": finding["check_id"], "gate_reason": finding["gate_reason"],
            "text": plain_line(finding, call.input_json.get("understanding") or {}), "language": check["language"]})
    return {"asset_version_id": version.id, "pass_state": pass_state(mark, reasons), "blocked_by": blocked_by,
            "headline": copy["headline"], "body_copy": copy["body_copy"], "copy_hash": ideas_qc.copy_hash(copy),
            "check_id": check["id"] if check else None, "problems": findings["fail"], "unsure": findings["unknown"],
            "facts": [{"id": fact["id"], "statement": fact["statement"], "source_quote": fact["source_quote"],
                       "checked": fact.get("confirmation") == "confirmed"} for fact in facts],
            "exportable": status["status"] == "exportable", "reasons": reasons}


def pass_ad(session, ctx, row, asset_version_id: str, *, copy_hash: str, check_id: str) -> MarketingAdQcMarkRecord:
    """Record that the user passed this ad, and with it the check that makes it exportable; the pass.

    ``copy_hash`` and ``check_id``: the copy and the check on the page when the user passed. The verification lists
    everything the pass stood on: each fact the ad cites, also one checked before; the product's look, unless the ad
    was made with a product photo, which answers for it; every finding of its check. A pass that already counts is
    returned as it is. The project moves on one revision only when a fact is newly checked: passing several ads on the
    same facts needs no refresh in between, and passing while AI drafts does not disturb the draft.

    Only a member may pass: it says a person looked, so a system identity is refused before anything is read."""
    if ctx.role not in ("owner", "member"):
        raise service.MarketingError("pass_forbidden", "只有工作区成员可以通过广告。", 403)
    service.ensure_active(session, ctx)
    if not config.PASS_IS_CHECK_ENABLED:
        raise service.MarketingError("pass_is_check_off", "现在不能这样通过广告。请刷新页面后再试。", 409)
    ads = ideas_export._ads(session, ctx, row, [asset_version_id])
    ideas_qc.hold(session, ctx, row)
    calls = ideas_checks.latest_by_asset(session, ctx, row.id)
    status = ideas_export.statuses(session, ctx, row, ads=[ads[asset_version_id]], calls=calls)[asset_version_id]
    blocked_by = blocks_pass(status["reasons"])
    if blocked_by:
        raise service.MarketingError("ad_not_passable", "这张广告现在还不能通过。请看它还差什么，处理好再点通过。",
                                     409, params={"asset_version_id": asset_version_id, "blocked_by": blocked_by})
    _, recipe = ads[asset_version_id]
    call = calls[asset_version_id]
    if copy_hash != ideas_qc.copy_hash(ideas_qc.copy_of(row, recipe)) or check_id != call.id:
        raise service.MarketingError("ad_changed", "这张广告刚刚有变化。请看过最新的内容再点通过。", 409,
                                     params={"asset_version_id": asset_version_id})
    latest = ideas_qc.current(session, ctx, row).get(asset_version_id)
    if pass_state(latest, status["reasons"]) == "counts":
        return latest
    cited = _cited_facts(row, status)
    newly_checked = _checks_new(cited)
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
