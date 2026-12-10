"""The pictures before the ways of telling are compared (#317, test-ladder design §5.6): what they cost at most.

When a claim has won, the page adds new ways of telling to it and gives each way of telling two pictures. It does so
with the paid calls the ideas page already has -- a drafting call, one picture each time, one check each -- each
admitted by the API under its own quote and reservation. This quote only adds their maxima into the number on the
button; no command confirms it, so it has no hash. Reads only.
"""
from __future__ import annotations

from decimal import Decimal

from app.generation.selection import SelectionError, authorize_paid, check_budget, check_guardrail

from . import ad_tests, ideas, ideas_checks, ideas_export, ideas_qc, ladder, ladder_rounds, service
from .first_batch import check_unit, image_choice, image_unit, money, planning_maximum


def quote(session, ctx, test, answers) -> dict:
    """``MarketingLadderGenerationQuote``: the most ``answers.count`` new ways of telling of the claim that won, the
    missing pictures of the ways it has (each gets ``ladder.IMAGES_PER_WAY``) and every picture's check may cost.

    ``available`` is false with the first of these that applies: the test has ended (``ladder_ended``); the latest
    round has no current, mature evaluation (``round_not_evaluated``); its result does not offer the ways of telling
    (``step_not_available``); the ideas are gone or not ready (``ideas_not_ready``); the product's first batch is
    still running (``first_batch_running``); a drafting call is queued, running or uncertain
    (``planning_in_progress``); the new ways do not fit (``ideas_full``); a price, a drafting or a check is not
    available (their codes); or, in BYOK, the paid calls are refused (``authorize_paid``, the dearest call over
    the per-call cap or the total over the Workspace's budget: ``check_budget`` and ``check_guardrail`` codes).
    The first four leave the claim (the fourth: the winner) and the lists empty; later ones still say what each
    step would cost, with a maximum of ``"0"``. A test that is not a ladder test is ``marketing_ladder_not_found``."""
    from app.generation.credential_binding import resolve_generation_credential
    service.ensure_active(session, ctx)
    ladder.ensure_ladder(test)
    now = ladder.latest(session, ctx, test)
    mode, count = now.row.execution_mode, answers.count
    image = image_choice(mode)
    reason, claim_id, ways = None, None, []
    if now.row.state == "closed":
        reason = "ladder_ended"
    elif now.read is None or not now.current:
        reason = "round_not_evaluated"
    elif "expressions" not in ladder.next_steps(now.view)[0]:
        reason = "step_not_available"
    else:
        claim_id = ladder_rounds.winning_claim(now)
    ideas_row, doc = ladder_rounds.source(session, ctx, test)
    angle = next((a for a in doc.angles if a.id == claim_id), None) if doc is not None and claim_id else None
    if reason is None and angle is None:
        reason = "ideas_not_ready"
    elif reason is None and ideas.first_batch_running(session, ctx, ideas_row):
        reason = "first_batch_running"
    elif reason is None and (call := service.latest_call(session, ctx, ideas_row.id)) is not None \
            and call.state in ("queued", "running", "uncertain"):
        reason = "planning_in_progress"
    elif reason is None and count > 0 and ideas.expressions_full(doc, angle, count):
        reason = "ideas_full"
    if reason is not None and reason in ("ladder_ended", "round_not_evaluated", "step_not_available", "ideas_not_ready"):
        return answer(test, answers, claim_id, reason, mode, image, [], [], Decimal("0"))
    ways = way_images(session, ctx, ideas_row, doc, angle, mode, {c["id"] for c in now.row.snapshot_json["plan"]["combinations"]})
    pictures = count * ladder.IMAGES_PER_WAY + sum(way["missing"] for way in ways)
    planning, _, planning_reason = planning_maximum(session, ctx, mode)
    price_reason = None
    try:
        picture = image_unit(image)
    except SelectionError as exc:
        picture, price_reason = Decimal("0"), exc.code
    check, check_cap = check_unit(session, ctx, mode)
    planned = (("ways_of_telling", 1 if count > 0 else 0, planning), ("images", pictures, picture),
               ("checks", pictures + unchecked(session, ctx, ideas_row, mode), check))
    total = sum((unit * quantity for _, quantity, unit in planned), Decimal("0"))
    steps = [{"step": step, "quantity": quantity, "unit_maximum": money(unit), "maximum_cost": money(unit * quantity)}
             for step, quantity, unit in planned]
    if reason is None:
        missing_key = mode == "byok" and pictures > 0 and not resolve_generation_credential(
            session, ctx, image["provider"]).get("active")
        reason = ("openai_key_required" if missing_key else None) or (planning_reason if mode == "byok" and count > 0 else None) or price_reason or check_cap["reason"]
    if reason is None and mode == "byok":
        try:
            authorize_paid(session, ctx)
            # The checks are one call (the page's checks call admits every unchecked picture at once); the others are
            # one drafting call and one call per picture.
            check_budget(session, ctx, max((unit * (quantity if step == "checks" else 1)
                                            for step, quantity, unit in planned if quantity > 0), default=Decimal("0")))
            check_guardrail(session, ctx, total)
        except SelectionError as exc:
            reason = exc.code
    return answer(test, answers, claim_id, reason, mode, image, ways, steps, total)


def answer(test, answers, claim_id, reason, mode, image, ways, steps, total) -> dict:
    return {"test_id": test.id, "kind": answers.kind, "claim_id": claim_id, "count": answers.count,
            "images_each": ladder.IMAGES_PER_WAY, "available": reason is None, "unavailable_reason": reason,
            "execution_mode": mode, "maximum_cost": money(total) if reason is None else "0", "currency": "USD",
            "image_provider": image["provider"], "image_model": image["model"], "ways_of_telling": ways, "steps": steps}


def unchecked(session, ctx, ideas_row, mode: str) -> int:
    """The pictures the page's checks call would check besides the ones this button makes, which are checked once
    they are made: every picture of the ideas made in ``mode`` with no check or no finished one (the rule of
    ``ideas_checks.quote_and_inputs``, counted without building each check's input, so it may count a picture
    that call would skip for a lost product photo) and every picture on the way (queued or running), which is
    unchecked once it is made."""
    latest = ideas_checks.latest_by_asset(session, ctx, ideas_row.id)
    made = sum(1 for version, _ in ideas.project_ads(session, ctx, ideas_row)
               if ideas_checks.mode_of(version) == mode
               and ((previous := latest.get(version.id)) is None
                    or previous.state not in (*ideas_checks.IN_FLIGHT, "succeeded")))
    return made + sum(1 for pending in ideas.pending_ads(session, ctx, ideas_row) if pending["state"] in ("queued", "running"))


def way_images(session, ctx, ideas_row, doc, angle, mode: str, in_round=frozenset()) -> list[dict]:
    """Each way of telling of the claim, in the claim's order: the combination that makes its pictures (the first of
    the ideas), the pictures it has and those it lacks. A picture counts when it is an ad of any of the way's
    combinations made in this execution mode that does not need to be made again and is not rejected, and each
    picture on the way (queued or running) counts as one."""
    own = {e.id: [c.id for c in doc.combinations if c.angle_id == angle.id and c.expression_id == e.id]
           for e in angle.expressions}
    wanted = {cid for combinations in own.values() for cid in combinations}
    made = [(version, recipe) for version, recipe in ideas.project_ads(session, ctx, ideas_row)
            if ad_tests.kept_ad(version, recipe).combination_id in wanted]
    made = [pair for pair in made if ad_tests.kept_ad(*pair).execution_mode == mode]
    status = ideas_export.statuses(session, ctx, ideas_row, made) if made else {}
    marks = ideas_qc.current(session, ctx, ideas_row)
    counted = [ad_tests.kept_ad(version, recipe).combination_id for version, recipe in made
               if status[version.id]["status"] != "needs_redo"
               and (marks.get(version.id) is None or marks[version.id].decision != "rejected")]
    counted += [pending["combination_id"] for pending in ideas.pending_ads(session, ctx, ideas_row)
                if pending["state"] in ("queued", "running")]
    return [{"expression_id": expression_id, "combination_id": combinations[0],
             "images": (images := sum(counted.count(cid) for cid in combinations)),
             "missing": max(0, ladder.IMAGES_PER_WAY - images),
             "in_latest_round": any(cid in in_round for cid in combinations)}
            for expression_id, combinations in own.items() if combinations]
