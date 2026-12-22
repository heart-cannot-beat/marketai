"""The pictures before the ways of telling are compared (#317, test-ladder design §5.6): what they cost at most.

When a claim has won, the page adds new ways of telling to it and gives each way of telling two pictures. It does so
with the paid calls the ideas page already has -- a drafting call, one picture each time, one check each -- each
admitted by the API under its own quote and reservation. This quote only adds their maxima into the number on the
button; no command confirms it, so it has no hash. Reads only. The drafting and the pictures of versions therefore
ask ``refuse_versions`` themselves whether the round they are for could start (#398).
"""
from __future__ import annotations

from decimal import Decimal

from app.generation.selection import SelectionError, authorize_paid, check_budget, check_guardrail

from . import ad_tests, auto_checks, ideas, ideas_checks, ideas_export, ideas_qc, ladder, ladder_rounds, service
from .first_batch import check_unit, image_unit, money, planning_maximum, project_image
from .ideas_contracts import MAX_BASE_PICTURES


def quote(session, ctx, test, answers) -> dict:
    """``MarketingLadderGenerationQuote``: the most ``answers.count`` new ways of telling of the claim that won (or,
    for ``elements``, new versions of the way of telling that won), the missing pictures of the ones it has (each
    way of telling gets ``ladder.IMAGES_PER_WAY``, each version one picture from each of the original's) and every
    picture's check may cost.

    ``available`` is false with the first of these that applies: the test has ended (``ladder_ended``); the latest
    round has no current, mature evaluation (``round_not_evaluated``); its result does not offer the step
    (``step_not_available``); the ideas are gone or not ready -- for ``elements`` also the way of telling or all the
    original's pictures are gone (``ideas_not_ready``); the product's first batch is still running
    (``first_batch_running``); a drafting call is queued, running or uncertain (``planning_in_progress``); the new
    ways or versions do not fit (``ideas_full``); for ``elements``, an original picture is no longer passed
    (``ads_not_passed``, as starting the elements round would answer), the original has more pictures than versions
    are made from (``original_pictures_too_many``, over ``MAX_BASE_PICTURES``), an original picture is an upload
    (``external_creative_not_regenerable``) or shows what the ideas no longer hold under its ad (``ideas_changed``,
    as preparing its versions' pictures would answer), or it may not be exported (``ads_not_exportable``, as starting
    the elements round would answer, #398: the round carries the original's pictures as they are, so no version makes
    up for one); the key of the supplier that makes the pictures is not bound
    (``openai_key_required``, or ``image_key_required`` for another supplier); a price, a drafting or a check is not
    available (their codes); or, in
    BYOK, the paid calls are refused (``authorize_paid``, the dearest call over the per-call cap or the total over
    the Workspace's budget: ``check_budget`` and ``check_guardrail`` codes). The first four leave the claim (the
    fourth: the winner) and the lists empty; later ones still say what each step would cost, with a maximum of
    ``"0"``. For ``elements``, ``not_exportable`` names the original's pictures that may not be exported, each with its
    status and reasons, whatever the reason given. A test that is not a ladder is ``marketing_ladder_not_found``."""
    from app.generation.credential_binding import resolve_generation_credential
    service.ensure_active(session, ctx)
    ladder.ensure_ladder(test)
    now = ladder.latest(session, ctx, test)
    mode, count, element = now.row.execution_mode, answers.count, answers.element
    elements = answers.kind == "elements"
    reason, claim_id, expression_id, held, won = None, None, None, None, None
    if now.row.state == "closed":
        reason = "ladder_ended"
    elif now.read is None or not now.current:
        reason = "round_not_evaluated"
    elif answers.kind not in ladder.next_steps(now.view)[0]:
        reason = "step_not_available"
    elif elements:
        held, won = ladder_rounds.winning_ways(session, ctx, now.rows)
        if won is None:
            reason = "step_not_available"
        else:
            first = next(c for c in held.snapshot_json["plan"]["combinations"] if c["id"] == won["combination_ids"][0])
            claim_id, expression_id = first["angle_id"], first["expression_id"]
    else:
        claim_id = ladder_rounds.winning_claim(now)
    ideas_row, doc = ladder_rounds.source(session, ctx, test)
    # The new pictures are made by whoever made the product's first batch (#366), at that supplier's price.
    image = project_image(session, ctx, ideas_row.id if ideas_row is not None else None, mode)
    angle = next((a for a in doc.angles if a.id == claim_id), None) if doc is not None and claim_id else None
    original = ladder_rounds.original_pictures(session, ctx, ideas_row, doc, held, won) if elements and angle is not None else None
    bases = [version.id for version, _ in original.ads] if original is not None else []
    back = held_back(session, ctx, ideas_row, original) if bases else {"unavailable_reason": None, "not_exportable": []}
    if reason is None and (angle is None or (elements and (not bases or all(e.id != expression_id for e in angle.expressions)))):
        reason = "ideas_not_ready"
    elif reason is None and ideas.first_batch_running(session, ctx, ideas_row):
        reason = "first_batch_running"
    elif reason is None and (call := service.latest_call(session, ctx, ideas_row.id)) is not None \
            and call.state in ("queued", "running", "uncertain"):
        reason = "planning_in_progress"
    elif reason is None and count > 0 and (len(doc.combinations) + count > ideas.MAX_COMBINATIONS if elements
                                           else ideas.expressions_full(doc, angle, count)):
        reason = "ideas_full"
    elif reason is None and back["unavailable_reason"] == "ads_not_passed":
        reason = "ads_not_passed"  # the elements round would refuse to start without them (#334)
    elif reason is None and elements and len(bases) > MAX_BASE_PICTURES:
        reason = "original_pictures_too_many"  # versions are made from at most that many (#334)
    elif reason is None and elements and uploaded(original.ads):
        reason = "external_creative_not_regenerable"
    elif reason is None and elements and not current(ideas_row, original.ads):
        reason = "ideas_changed"
    elif reason is None:
        reason = back["unavailable_reason"]
    kept = {"expression_id": expression_id, "element": element, "base_asset_version_ids": bases,
            "not_exportable": back["not_exportable"], "images_each": len(bases) if elements else ladder.IMAGES_PER_WAY}
    if reason is not None and reason in ("ladder_ended", "round_not_evaluated", "step_not_available", "ideas_not_ready"):
        return answer(test, answers, claim_id, reason, mode, image, [], [], Decimal("0"), **kept)
    if elements:
        versions = version_images(session, ctx, ideas_row, doc, angle.id, expression_id, original.combination_id, element,
                                  bases, mode)
        pictures = count * len(bases) + sum(version["missing"] for version in versions)
        drafting, ways = "element_versions", []
    else:
        ways = way_images(session, ctx, ideas_row, doc, angle, mode, {c["id"] for c in now.row.snapshot_json["plan"]["combinations"]})
        pictures = count * ladder.IMAGES_PER_WAY + sum(way["missing"] for way in ways)
        drafting, versions = "ways_of_telling", []
    planning, _, planning_reason = planning_maximum(session, ctx, mode)
    price_reason = None
    try:
        picture = image_unit(image)
    except SelectionError as exc:
        picture, price_reason = Decimal("0"), exc.code
    check, check_cap = check_unit(session, ctx, mode)
    planned = ((drafting, 1 if count > 0 else 0, planning), ("images", pictures, picture),
               ("checks", pictures + unchecked(session, ctx, ideas_row, mode), check))
    total = sum((unit * quantity for _, quantity, unit in planned), Decimal("0"))
    steps = [{"step": step, "quantity": quantity, "unit_maximum": money(unit), "maximum_cost": money(unit * quantity)}
             for step, quantity, unit in planned]
    if reason is None:
        missing_key = mode == "byok" and pictures > 0 and not resolve_generation_credential(
            session, ctx, image["provider"]).get("active")
        key_reason = "openai_key_required" if image["provider"] == "openai" else "image_key_required"
        reason = (key_reason if missing_key else None) or (planning_reason if mode == "byok" and count > 0 else None) or price_reason or check_cap["reason"]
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
    return answer(test, answers, claim_id, reason, mode, image, ways, steps, total, versions=versions, **kept)


def answer(test, answers, claim_id, reason, mode, image, ways, steps, total, *, expression_id=None, element=None,
           base_asset_version_ids=(), not_exportable=(), versions=(), images_each=None) -> dict:
    return {"test_id": test.id, "kind": answers.kind, "claim_id": claim_id, "expression_id": expression_id,
            "element": element, "base_asset_version_ids": list(base_asset_version_ids), "count": answers.count,
            "images_each": ladder.IMAGES_PER_WAY if images_each is None else images_each,
            "available": reason is None, "unavailable_reason": reason, "not_exportable": list(not_exportable),
            "execution_mode": mode, "maximum_cost": money(total) if reason is None else "0", "currency": "USD",
            "image_provider": image["provider"], "image_model": image["model"], "ways_of_telling": ways,
            "versions": list(versions), "steps": steps}


def held_back(session, ctx, ideas_row, original) -> dict:
    """Whether the original's pictures (``ladder_rounds.original_pictures``) keep the elements round from starting, by
    the round's own judgement and in the keys its refusal reads (``ladder_rounds.refuse``): ``unavailable_reason`` is
    ``ads_not_passed`` (each in ``not_passed``), ``ads_not_exportable`` (each in ``not_exportable``) or None.

    No reason is left to the paid step. The only ones it could settle are a missing and a failed check, and a picture a
    round was frozen with has a finished check, which is never made again. The others are put right for free: the fact
    or the photo as it was, or the pass confirmed again."""
    passed = {version.id for version, _ in ideas_qc.passed_ads(session, ctx, ideas_row)}
    not_passed = [image for image in original.images if image not in passed]
    refused = ad_tests.not_exportable(session, ctx, ideas_row, original.ads, [ad_tests.kept_ad(*pair) for pair in original.ads])
    return {"unavailable_reason": "ads_not_passed" if not_passed else "ads_not_exportable" if refused else None,
            "not_passed": not_passed, "not_exportable": refused}


def refuse_versions(session, ctx, ideas_row, angle_id: str, expression_id: str) -> None:
    """Refuse to pay for versions of this way of telling, or for a picture of one, when the elements round they are for
    could not start with the original's pictures (#398). The refusal is the one starting that round gives, so a quote
    read before a fact, a photo or a pass changed cannot be paid.

    They are for the product's test in progress when it is a ladder from these ideas, its result offers a round of
    elements and this way of telling is the one that won. Any other versions are not refused here."""
    test = ad_tests.in_progress(session, ctx, ideas_row.product_id)
    if test is None or not ladder.is_ladder(test) or test.source_project_id != ideas_row.id:
        return
    now = ladder.latest(session, ctx, test)
    if "elements" not in ladder.next_steps(now.view)[0]:
        return
    held, won = ladder_rounds.winning_ways(session, ctx, now.rows)
    _, doc = ladder_rounds.source(session, ctx, test)
    if won is None or doc is None:
        return
    original = ladder_rounds.original_pictures(session, ctx, ideas_row, doc, held, won)
    if original.combination_id != ladder_rounds.original_of(doc).get((angle_id, expression_id)):
        return
    back = held_back(session, ctx, ideas_row, original)
    if back["unavailable_reason"] is not None:
        ladder_rounds.refuse(back)


def uploaded(ads) -> bool:
    """Whether any of the original's pictures (image, recipe) is an upload (an upload is not an edit source)."""
    from .ideas_revisions import _uploaded
    return any(_uploaded(recipe) for _, recipe in ads)


def current(ideas_row, ads) -> bool:
    """Whether each of the original's pictures (image, recipe) still shows what the ideas hold under its ad, as a
    correction needs (``ideas_revisions._current_content``): a redraft keeps combination ids, so a frozen picture may
    show words the ideas no longer have, and every version made from it would keep them."""
    from .ideas_revisions import _current_content
    try:
        for _, recipe in ads:
            _current_content(ideas_row, ideas.intent_of(recipe))
    except service.MarketingError:
        return False
    return True


def unchecked(session, ctx, ideas_row, mode: str) -> int:
    """The pictures the page's checks call would check besides the ones this button makes, which are checked once
    they are made: every picture of the ideas made in ``mode`` with no check or no finished one that can still be
    used (the rule of ``ideas_checks.quote_and_inputs``, counted without building each check's input, so it may count
    a picture that call would skip because it cannot be sent) and every picture on the way (``ideas.ON_THE_WAY``),
    which is unchecked once it is made. A picture confirmed together with its check (#381) is neither while that check
    is on its way: the number the user agreed to then already included it. That money is in no reservation until each
    check is admitted (plan D6), so the quote's limit test does not see it; the admission still enforces the limits."""
    latest = ideas_checks.latest_by_asset(session, ctx, ideas_row.id)
    expected = auto_checks.expected(session, ctx, ideas_row.id)
    made = [(version, recipe) for version, recipe in ideas.project_ads(session, ctx, ideas_row)
            if ideas_checks.mode_of(version) == mode and version.id not in expected
            and ((previous := latest.get(version.id)) is None
                 or previous.state not in (*ideas_checks.IN_FLIGHT, "succeeded"))]
    unusable = ideas_checks.unusable(session, ctx, ideas_row, made, latest)
    paid_for = auto_checks.runs_with_check_ordered(session, ctx, ideas_row.id)
    on_the_way = sum(1 for pending in ideas.pending_ads(session, ctx, ideas_row, with_run=True)
                     if pending["state"] in ideas.ON_THE_WAY and pending["generation_run_id"] not in paid_for)
    return len(made) - len(unusable) + on_the_way


def edited_from(recipe) -> str | None:
    """The picture an ad's image was made from: the edit source of a generated one (``ideas.source_of``), the
    image a crop or rotation was made of, else None."""
    return ideas.source_of(recipe) or ((recipe.canonical_json or {}).get("image_edit") or {}).get("source_asset_version_id")


def counted_pictures(session, ctx, ideas_row, wanted, mode: str) -> list[tuple[str, str | None]]:
    """(combination id, the picture it was first made from or None) of each picture that counts for the combinations
    ``wanted``: an ad made in this execution mode that does not need to be made again and is not rejected, and each
    picture on the way (``ideas.ON_THE_WAY``).

    The picture it was made from is followed back through the ideas' ads while that is a picture of the same
    combination: a correction, image tool, crop or rotation of a version's picture is made from that picture, so it
    counts for the original picture that one was made from (#321)."""
    ads = ideas.project_ads(session, ctx, ideas_row)
    by_id = {version.id: recipe for version, recipe in ads}

    def first_source(combination_id, source):
        seen = set()
        while source in by_id and source not in seen and \
                (ideas.intent_of(by_id[source]).get("combination") or {}).get("id") == combination_id:
            seen.add(source)
            source = edited_from(by_id[source])
        return source

    made = [(version, recipe) for version, recipe in ads if ad_tests.kept_ad(version, recipe).combination_id in wanted]
    made = [pair for pair in made if ad_tests.kept_ad(*pair).execution_mode == mode]
    status = ideas_export.statuses(session, ctx, ideas_row, made) if made else {}
    marks = ideas_qc.current(session, ctx, ideas_row)
    counted = []
    for version, recipe in made:
        if status[version.id]["status"] != "needs_redo" and (marks.get(version.id) is None
                                                               or marks[version.id].decision != "rejected"):
            combination_id = ad_tests.kept_ad(version, recipe).combination_id
            counted.append((combination_id, first_source(combination_id, edited_from(recipe))))
    return counted + [(pending["combination_id"], first_source(pending["combination_id"], pending["source_asset_version_id"]))
                      for pending in ideas.pending_ads(session, ctx, ideas_row, with_source=True)
                      if pending["state"] in ideas.ON_THE_WAY and pending["combination_id"] in wanted]


def way_images(session, ctx, ideas_row, doc, angle, mode: str, in_round=frozenset()) -> list[dict]:
    """Each way of telling of the claim, in the claim's order: the combination that makes its pictures (its original,
    the first of the ideas), the pictures it has and those it lacks. A picture counts when it is an ad of the original
    made in this execution mode that does not need to be made again and is not rejected, and each picture on the way
    (queued or running) counts as one: the ways round carries the original's pictures only, not a version's (#334)."""
    own = {e.id: [c.id for c in doc.combinations if c.angle_id == angle.id and c.expression_id == e.id]
           for e in angle.expressions}
    counted = [cid for cid, _ in counted_pictures(session, ctx, ideas_row, {cids[0] for cids in own.values() if cids}, mode)]
    return [{"expression_id": expression_id, "combination_id": combinations[0],
             "images": (images := counted.count(combinations[0])),
             "missing": max(0, ladder.IMAGES_PER_WAY - images),
             "in_latest_round": any(cid in in_round for cid in combinations)}
            for expression_id, combinations in own.items() if combinations]


def version_images(session, ctx, ideas_row, doc, angle_id, expression_id, original, element, bases, mode: str) -> list[dict]:
    """Each version of the original (``original``, its combination id), in the ideas' order: another combination of
    the claim and way of telling whose ``elements`` names ``element`` (the rule of ``ladder_rounds.element_items``),
    its counted pictures and the original's pictures it has none made from."""
    versions = [c for c in doc.combinations if c.angle_id == angle_id and c.expression_id == expression_id
                and c.id != original and c.elements.get(element)]
    counted = counted_pictures(session, ctx, ideas_row, {c.id for c in versions}, mode)
    return [{"combination_id": c.id, "value": c.elements[element],
             "images": sum(1 for cid, _ in counted if cid == c.id),
             "missing": len(missing := [base for base in bases if (c.id, base) not in counted]), "missing_from": missing}
            for c in versions]
