"""The next round of a ladder test (#320, ADR 0020, test-ladder design §5.5-§5.7): what it compares, what it
costs, whether it can start, and starting it.

Once a round has its result the user goes on in the same test, by ``kind``: the ways of telling of the claim that
won (``expressions``), one element of the way of telling that won (``elements``), the best two groups again
(``rerun_top_two``) or new claims with the best two (``new_claims``). The round asks only its budget, its days,
its start and, for elements, the element; the rest is the first round's, the cost per order the ladder's and the
cap the test's latest (``ladder.limits``). Quoting reads only; starting the round runs the same computation and
confirms its hash.
"""
from __future__ import annotations

from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.adapters.persistence.models import new_id, utcnow
from app.platform.audit import append_event

from . import ad_test_plans as plans, ad_tests, ideas, ideas_qc, ladder, service, workflow
from .ideas_contracts import Ideas
from .models import MarketingProjectRecord, MarketingTestCapChangeRecord
from .reuse import IDEAS
from .workflow_contracts import MIN_ADDS_TO_CART, FreezeRound
from .workflow_models import MarketingCreativeReuseRecord as Reuse

#: The stage of each kind of next round; a rerun keeps the stage of the round it runs again.
STAGES = {"expressions": "match_expressions", "elements": "optimize_elements", "new_claims": "screen_angles"}
#: Why a next round cannot start, in the order the quote checks them; the quote names the first that applies.
UNAVAILABLE = ("ladder_ended", "round_not_evaluated", "step_not_available", "ideas_not_ready", "no_new_claims",
               "ads_not_passed", "ads_not_exportable", "ladder_groups_too_few", "passed_ads_execution_mixed",
               "start_date_past", "ladder_rounds_used_up", "ladder_budget_short", "plan_invalid", "checks_unavailable")
#: The note of a round closed because the next one starts, in its plan's strategy language (``n``: the new round's number).
NEXT_ROUND_NOTE = {"en-US": "Closed to start round {n}.", "zh-CN": "开第 {n} 轮时关上这一轮。"}
#: The note of the round a "stop here" closes when the user wrote none, in its plan's strategy language.
END_NOTE = {"en-US": "Stopped here.", "zh-CN": "先到这里。"}


def nothing() -> SimpleNamespace:
    """``grouped`` when an earlier reason stops the round: no groups and no ads. Its lists reach the quote, so each
    call has its own."""
    return SimpleNamespace(items=[], pairs=[], kept=[], not_passed=[], reason=None)


def quote(session, ctx, test, answers) -> dict:
    """``MarketingLadderRoundQuote``: what the next round of this ladder test compares, whether its budget is
    enough, what the test has left and what starting costs at most. Reads only.

    ``available`` is false with the first of ``UNAVAILABLE`` that applies: the test has ended (``ladder_ended``);
    the latest round has no current, mature evaluation (``round_not_evaluated``); its result does not offer this
    step (``step_not_available``); the ideas are gone or not ready (``ideas_not_ready``); no claim with passed ads
    is new to the test (``no_new_claims``); an image carried over is no longer passed (``ads_not_passed``, named in
    ``not_passed``); an ad may not be exported (``ads_not_exportable``, each named); fewer than two groups
    (``ladder_groups_too_few``); an ad of the other execution mode (``passed_ads_execution_mixed``); a real round
    would start in the past (``start_date_past``); no round is left (``ladder_rounds_used_up``); the round's budget
    is over what is left (``ladder_budget_short``); the plan fails a confirming check (``plan_invalid``, named in
    ``plan_error``) or the check cannot be admitted (``checks_unavailable``). A test that is not a ladder test is
    ``marketing_ladder_not_found``; a claim added back that may not come back is ``ladder_claim_not_retestable``
    (409, ``params.claim_ids``)."""
    return quoted(session, ctx, test, answers)[0]


def quoted(session, ctx, test, answers):
    """The quote, and what starting the round takes from it (``made``): the ideas (``ideas_row``), the round's
    ads with their images and recipes (``pairs``, ``kept``), the plan, the round to freeze and the latest round
    as read (``latest``). Starting runs this same computation, so the hash it confirms covers what it starts."""
    service.ensure_active(session, ctx)
    ladder.ensure_ladder(test)
    now = ladder.latest(session, ctx, test)
    rows, row = now.rows, now.row
    stage = row.snapshot_json["plan"]["stage"] if answers.kind == "rerun_top_two" else STAGES[answers.kind]
    target = Decimal(test.ladder_json["target_cost"])
    rules = ladder.round_rules(stage, adds_to_cart_tracked=test.ladder_json["adds_to_cart_tracked"], target_cost=target)
    protocol, mode = rules.protocol, row.execution_mode
    reason = None
    if row.state == "closed":
        reason = "ladder_ended"
    elif now.read is None or not now.current:
        reason = "round_not_evaluated"
    elif answers.kind not in ladder.next_steps(now.view)[0]:
        reason = "step_not_available"
    ideas_row, doc = source(session, ctx, test)
    if reason is None and doc is None:
        reason = "ideas_not_ready"
    found = grouped(session, ctx, now, ideas_row, doc, answers) if reason is None else nothing()
    reason = reason or found.reason
    refused = ad_tests.not_exportable(session, ctx, ideas_row, found.pairs, found.kept) if found.kept else []
    if reason is None and refused:
        reason = "ads_not_exportable"
    items = found.items
    if reason is None and len(items) < 2:
        reason = "ladder_groups_too_few"
    if reason is None and any(ad.execution_mode != mode for ad in found.kept):
        reason = "passed_ads_execution_mixed"
    when = dates(rows[0], answers, protocol)
    if reason is None and mode == "byok" and when.start < when.today:  # a real round's rules are set before it starts
        reason = "start_date_past"
    cap = ladder.cap(session, ctx, test, rows)
    if reason is None and cap["remaining_rounds"] == 0:
        reason = "ladder_rounds_used_up"
    if reason is None and answers.round_budget > Decimal(cap["remaining_budget"]):
        reason = "ladder_budget_short"

    first = rows[0].snapshot_json["plan"]
    # The next plan carries the cap in effect now; the rest of the delivery is the first round's.
    conditions = plans.Conditions(audience=first["audience"], landing_page=first["landing_page"], offer=first["offer"],
                                  placement=first["placement"], currency=first["currency"],
                                  max_small_rounds=cap["max_small_rounds"], media_budget=Decimal(cap["media_budget"]))
    orders = stage == "optimize_elements"
    unit, estimate_source = estimated_cost(answers.kind, stage, now.read, target)
    share = plans.estimate(len(items), answers.round_budget, unit, protocol,
                           need=ladder.ORDERS_PER_GROUP if orders else MIN_ADDS_TO_CART) if items else None
    plan = freeze = plan_error = None
    if len(items) >= 2:  # the plan's question and limits show even when another reason stops the round
        def build():
            written = plans.build_ladder_plan(
                ideas_row, found.kept[:sum(len(item["asset_version_ids"]) for item in items)], items, stage,
                SimpleNamespace(round_budget=answers.round_budget, duration_days=answers.duration_days,
                                target_cost=target), conditions, rules, unit_cost=unit, element=answers.element)
            plans.check_plan(ideas_row, written)
            return written
        plan, freeze, invalid, plan_error = ad_tests.written(build, lambda _plan: FreezeRound(
            start_date=when.start, end_date=when.end, account_timezone=when.timezone, execution_mode=mode,
            protocol=protocol, attribution_window=rules.attribution_window))
        reason = reason or invalid
    if reason != "plan_invalid":
        plan_error = None
    checks = ad_tests.checks_quote(session, ctx, mode, len(found.kept))
    if reason is None and not checks["available"]:
        reason = "checks_unavailable"
    resolved = {**plans.as_dict(conditions), "account_timezone": when.timezone, "start_date": when.start.isoformat(),
                "attribution_window": rules.attribution_window, "execution_mode": mode}
    digest = ladder.round_quote_hash(test.revision, ideas_row.revision if ideas_row else None, found.kept, answers,
                                     resolved, checks, protocol, plan.model_dump(mode="json") if plan else None, cap)
    made = SimpleNamespace(ideas_row=ideas_row, pairs=found.pairs, kept=found.kept, plan=plan, freeze=freeze, latest=now)
    return {"available": reason is None, "unavailable_reason": reason, "plan_error": plan_error,
            "not_exportable": refused, "not_passed": found.not_passed, "test_revision": test.revision,
            "ideas_revision": ideas_row.revision if ideas_row else None, "ordinal": len(rows) + 1,
            "kind": answers.kind, "element": answers.element, "compares": ladder.COMPARES[stage],
            "metric": rules.metric, "attribution_window": rules.attribution_window,
            "attribution_lag_days": protocol.attribution_lag_days, "execution_mode": mode,
            "question": plan.question if plan else None, "limitations": list(plan.limitations) if plan else [],
            "subjects": [{key: item[key] for key in ("title", "angle_id", "expression_id", "combination_ids",
                                                     "asset_version_ids")}
                         | {"budget": share["budget"], "expected": share["expected_orders"]} for item in items],
            "target_cost": plans.money(target), "round_budget": plans.money(answers.round_budget),
            "currency": conditions.currency, "duration_days": answers.duration_days,
            "min_adds_to_cart": MIN_ADDS_TO_CART if rules.metric == "cost_per_add_to_cart" else None,
            "min_purchases": ladder.ORDERS_PER_GROUP if orders else None,
            "estimated_cost": plans.money(unit), "estimate_source": estimate_source,
            "tier": share["tier"] if share else None, "needed_budget": share["needed_budget"] if share else None,
            "suggested_subjects": share["suggested_subjects"] if share else None, "cap": cap,
            "start_date": when.start, "end_date": when.end, "conclusion_date": when.conclusion,
            "account_timezone": when.timezone,
            "checks": {key: checks[key] for key in ("available", "unavailable_reason", "quantity", "maximum_cost", "currency")},
            "quote_hash": digest}, made


def refuse(quoted) -> None:
    """The quote's own reason as the start's refusal (409): the page shows the same quote, so it already says why.
    The reasons a ladder's first round shares are refused as ``ad_tests.refuse`` refuses them. ``start`` refuses
    with this."""
    reason = quoted["unavailable_reason"]
    if reason == "ladder_ended":
        raise service.MarketingError("ladder_ended", "这个测试已经结束，不能再开下一轮。", 409)
    if reason == "round_not_evaluated":
        raise service.MarketingError("round_not_evaluated", "最近一轮还没有最新的结果：先看结果，再开下一轮。", 409)
    if reason == "step_not_available":
        raise service.MarketingError("step_not_available", "按最近一轮的结果，现在不能开这一种下一轮。", 409)
    if reason == "no_new_claims":
        raise service.MarketingError("no_new_claims", "还没有没测过的主张：先在广告想法里加主张、质检通过，再开这一轮。", 409)
    if reason == "ads_not_passed":
        raise service.MarketingError("ads_not_passed", "这一轮要带上的图有的已经不再通过质检。", 409,
                                     params={"asset_version_ids": quoted["not_passed"]})
    if reason == "ladder_groups_too_few":
        raise service.MarketingError("ladder_groups_too_few", "这一轮不到两组，比不了。", 409)
    if reason == "ladder_rounds_used_up":
        raise service.MarketingError("ladder_rounds_used_up", "这个测试的轮数已经用完：先提高上限。", 409,
                                     params={"max_small_rounds": quoted["cap"]["max_small_rounds"]})
    if reason == "ladder_budget_short":
        raise service.MarketingError("ladder_budget_short", "这一轮的预算超过了剩下的总预算：调低预算或先提高上限。", 409,
                                     params={"remaining_budget": quoted["cap"]["remaining_budget"],
                                             "round_budget": quoted["round_budget"]})
    ad_tests.refuse(quoted)


def start(session, ctx, test, revision: int, body) -> MarketingProjectRecord:
    """Start the next round of a ladder test in the same test (design §5.5-§5.7, E8): one command, one transaction.

    It closes the latest round with the internal reason ``next_round`` and a note in its plan's language; writes
    the plan the quote wrote as the test's plan, confirmed as its next revision; freezes the new round with the
    quoted dates, mode, protocol and the cap in effect now; puts each of its ads into it as it is, under the
    combination its image was made from; and admits the "look together" check of each ad, reserving its maximum
    in BYOK. The ideas and their ads are not changed, and no round's frozen snapshot is. Its ad package is then
    made by ``ad_tests.complete_start``, as for the first round.

    ``revision`` is the test's (``get_marketing_ladder``'s ETag). Refused with 409, writing nothing: the test
    changed since -- another tab started a round (``stale_marketing_revision``); the round's ads, the answers,
    a default, the cap or the check maximum changed since the quote (``ladder_round_quote_changed``); the
    quote's own reason (``refuse``); a claim added back may not come back (``ladder_claim_not_retestable``); an ad
    is not passed on the Workspace's shared review chain (``passed_ad_review_rejected``). A test that is not a
    ladder test is ``marketing_ladder_not_found`` (404)."""
    from app.generation.review import project_effective_review
    from .plan_review import stored_plan
    service.ensure_active(session, ctx)
    ladder.ensure_ladder(test)
    # One start at a time in a Workspace (PostgreSQL), and the test locked: its rounds, its cap and the quote are
    # all read after both locks. SQLite serializes writers anyway.
    workflow.serialize_workspace(session, ctx)
    session.execute(select(MarketingProjectRecord.id).where(
        MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.id == test.id).with_for_update())
    session.refresh(test)
    if test.revision != revision:
        raise service.MarketingError("stale_marketing_revision", "内容已更新，请刷新后重试。", 409)
    quote, made = quoted(session, ctx, test, body.answers)
    # The page sends the images of the groups it shows; any other image the round would carry is covered by the hash.
    shown = sorted({image for subject in quote["subjects"] for image in subject["asset_version_ids"]})
    if quote["quote_hash"] != body.quote_hash or sorted(set(body.asset_version_ids)) != shown:
        raise service.MarketingError("ladder_round_quote_changed", "这一轮的广告或报价有变化，请看一眼再开始。", 409)
    if not quote["available"]:
        refuse(quote)
    rejected = sorted(ad.asset_version_id for ad in made.kept
                      if project_effective_review(session, ctx, ad.asset_version_id) in ad_tests.NOT_PASSED)
    if rejected:
        raise service.MarketingError(
            "passed_ad_review_rejected", "有通过质检的广告在别处已被判为不通过，不能拿去测试。请打回它或换一张。", 409,
            params={"asset_version_ids": rejected})

    previous = made.latest.row
    workflow.mutate(session, ctx, previous, previous.revision)
    language = previous.snapshot_json["plan"].get("strategy_language")
    note = NEXT_ROUND_NOTE.get(language, NEXT_ROUND_NOTE["en-US"]).format(n=quote["ordinal"])
    workflow.close(session, ctx, previous, SimpleNamespace(reason=ladder.NEXT_ROUND, note=note))
    test.plan_json = stored_plan(made.plan, None)
    test.revision += 1
    session.flush()
    service.checkpoint(session, ctx, test, "confirm_plan")
    frozen = workflow.freeze(session, ctx, test, test.revision, made.freeze)
    ad_tests.attach_ads(session, ctx, made.ideas_row, frozen, made)
    calls, maximum = ad_tests.admit_checks(session, ctx, frozen, quote)
    append_event(session, event_type="marketing.ladder_round_started", resource_type="marketing_project",
                 resource_id=test.id,
                 details={"previous_round_id": previous.id, "round_id": frozen.id, "ordinal": frozen.ordinal,
                          "kind": body.answers.kind, "element": body.answers.element,
                          "claim_ids": sorted(set(body.answers.claim_ids)),
                          "source_project_id": made.ideas_row.id, "ideas_revision": made.ideas_row.revision,
                          "quote_hash": quote["quote_hash"],
                          "asset_version_ids": sorted(ad.asset_version_id for ad in made.kept),
                          "check_ids": [call.id for call in calls], "maximum_cost": maximum})
    session.flush()
    return test


def raise_cap(session, ctx, test, revision: int, body) -> MarketingProjectRecord:
    """Raise a ladder test's total media budget and maximum number of rounds (design §5.7, E9): one record, never
    a rewrite. The record keeps the cap it replaces, so the history reads from the records alone; the rounds'
    frozen snapshots and the earlier records are not touched, and the next quote and freeze read it
    (``ladder.limits``). The test's revision goes up by one.

    ``revision`` is the test's (``get_marketing_ladder``'s ETag). Refused with 409, writing nothing:
    ``stale_marketing_revision``; the test has ended (``ladder_ended``); either number lower than now
    (``cap_lowered``); neither higher (``cap_not_raised``); a higher total budget still under what the test has
    spent (``cap_below_spent``, ``params.spent``). A test that is not a ladder test is
    ``marketing_ladder_not_found`` (404)."""
    service.ensure_active(session, ctx)
    ladder.ensure_ladder(test)
    workflow.serialize_workspace(session, ctx)
    session.execute(select(MarketingProjectRecord.id).where(
        MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.id == test.id).with_for_update())
    session.refresh(test)
    if test.revision != revision:
        raise service.MarketingError("stale_marketing_revision", "内容已更新，请刷新后重试。", 409)
    rounds = ladder.latest(session, ctx, test).rows
    if rounds[-1].state == "closed":
        raise service.MarketingError("ladder_ended", "这个测试已经结束，不能再提高上限。", 409)
    budget, limit = ladder.limits(session, ctx, test, rounds)
    new_budget, new_limit = Decimal(body.media_budget), body.max_small_rounds
    if new_budget < budget or new_limit < limit:
        raise service.MarketingError("cap_lowered", "总预算和轮数只能提高，不能调低。", 409,
                                     params={"media_budget": ladder.money(budget), "max_small_rounds": limit})
    if new_budget == budget and new_limit == limit:
        raise service.MarketingError("cap_not_raised", "总预算或轮数要至少提高一个。", 409,
                                     params={"media_budget": ladder.money(budget), "max_small_rounds": limit})
    spent = workflow.project_spend(session, ctx, rounds)
    if new_budget > budget and new_budget < spent:
        raise service.MarketingError("cap_below_spent", "总预算不能低于已经花掉的钱。", 409,
                                     params={"spent": ladder.money(spent)})
    session.add(MarketingTestCapChangeRecord(
        id=new_id("mcap"), workspace_id=ctx.workspace_id, project_id=test.id, from_media_budget=budget,
        media_budget=new_budget, from_max_small_rounds=limit, max_small_rounds=new_limit, note=body.note,
        actor_id=ctx.initiator_id))
    test.revision += 1
    append_event(session, event_type="marketing.ladder_cap_raised", resource_type="marketing_project",
                 resource_id=test.id,
                 details={"from_media_budget": ladder.money(budget), "media_budget": ladder.money(new_budget),
                          "from_max_small_rounds": limit, "max_small_rounds": new_limit, "revision": test.revision})
    session.flush()
    return test


def end(session, ctx, test, revision: int, body) -> MarketingProjectRecord:
    """Stop a ladder test here (design §5.5, E10): its latest round closes, whatever state it is in, and the test
    ends. A round with its ad package is evaluated first, once, so its latest report counts. The round closes as
    ``asset_only`` when the test ran with real delivery (BYOK) and a group of any of its elements rounds passed by
    orders (``ladder.asset_only``), else as ``user_stopped``; never ``completed``, and no combination is
    confirmed as reusable. Its note is ``body.note``, or "Stopped here." in its plan's language. The test's
    revision goes up by one.

    ``revision`` is the test's (``get_marketing_ladder``'s ETag). Refused with 409, writing nothing:
    ``stale_marketing_revision``; the test has ended already (``ladder_ended``). A test that is not a ladder test
    is ``marketing_ladder_not_found`` (404)."""
    service.ensure_active(session, ctx)
    ladder.ensure_ladder(test)
    workflow.serialize_workspace(session, ctx)
    session.execute(select(MarketingProjectRecord.id).where(
        MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.id == test.id).with_for_update())
    session.refresh(test)
    if test.revision != revision:
        raise service.MarketingError("stale_marketing_revision", "内容已更新，请刷新后重试。", 409)
    row = ladder.latest(session, ctx, test).row
    if row.state == "closed":
        raise service.MarketingError("ladder_ended", "这个测试已经结束了。", 409)
    workflow.mutate(session, ctx, row, row.revision)
    # Evaluated once, before the reason is read, so the latest report counts; the close then takes this evaluation.
    ready = workflow.scoped(session, ctx, workflow.Handoff, round_id=row.id, state="ready")
    evaluation = workflow.evaluate(session, ctx, row) if ready else None
    reason = "asset_only" if ladder.asset_only(session, ctx, test, row) else "user_stopped"
    language = row.snapshot_json["plan"].get("strategy_language")
    note = body.note or END_NOTE.get(language, END_NOTE["en-US"])
    workflow.close_evaluated(session, ctx, row, SimpleNamespace(reason=reason, note=note), evaluation)
    test.revision += 1
    append_event(session, event_type="marketing.ladder_ended", resource_type="marketing_project", resource_id=test.id,
                 details={"round_id": row.id, "reason": reason, "evaluation_id": row.close_json["evaluation_id"],
                          "revision": test.revision})
    session.flush()
    return test


def source(session, ctx, test):
    """The ideas the test came from and their ideas; the ideas are None when the row is gone, not ready or no
    longer read by the contract."""
    row = session.scalar(select(MarketingProjectRecord).where(
        MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.id == test.source_project_id,
        MarketingProjectRecord.flow == ideas.FLOW))
    if row is None or row.state != "ideas_ready" or not row.ideas_json:
        return row, None
    try:
        return row, Ideas.model_validate(row.ideas_json)
    except ValueError:
        return row, None


def dates(first, answers, protocol) -> SimpleNamespace:
    """The round's start, last day and result day under ``protocol``, in the first round's ad account time zone;
    the start is tomorrow there unless answered."""
    timezone = first.timezone
    today = utcnow().astimezone(ZoneInfo(timezone)).date()
    start, end, conclusion = plans.schedule(answers.start_date or today + timedelta(days=1), answers.duration_days, protocol)
    return SimpleNamespace(timezone=timezone, today=today, start=start, end=end, conclusion=conclusion)


def estimated_cost(kind: str, stage: str, read: dict | None, target: Decimal) -> tuple[Decimal, str]:
    """What one add to cart -- one order on an elements round -- is estimated to cost, and where that comes from
    (E12): the latest round's spend over its adds (its winner's before the ways of telling, all its groups' for a
    rerun or new claims); else, and on an elements round, the ladder's cost per order (over the adds it takes)."""
    if stage == "optimize_elements":
        return target, "target"
    groups = [g for g in (read["groups"] if read else []) if g["adds_to_cart"] is not None
              and (kind != "expressions" or g["outcome"] == "won")]
    spend = sum((Decimal(g["spend"]) for g in groups), Decimal(0))
    adds = sum((Decimal(g["adds_to_cart"]) for g in groups), Decimal(0))
    if spend > 0 and adds > 0:
        return spend / adds, "last_round"
    return target / ladder.ADDS_PER_ORDER, "target"


def present(doc: Ideas, ads) -> list:
    """The ads whose claim and combination are still in the ideas: only they make groups and names (an ad of one
    taken out needs making again, and ``ads_not_exportable`` names it)."""
    angles, combos = {a.id for a in doc.angles}, {c.id for c in doc.combinations}
    return [ad for ad in ads if ad.angle_id in angles and ad.combination_id in combos]


def original_of(doc: Ideas) -> dict[tuple[str, str], str]:
    """The original of each way of telling: its first combination in the ideas, by (claim, way of telling).
    Versions are added after it (``ideas.start_addition``), so a later combination of the same way is a version."""
    first: dict[tuple[str, str], str] = {}
    for combination in doc.combinations:
        first.setdefault((combination.angle_id, combination.expression_id), combination.id)
    return first


def originals(doc: Ideas, ads) -> list:
    """The ads a claims or ways-of-telling round carries (#334): those of each way of telling's original, in their
    order. A version's ads wait for an elements round, so each way of telling brings its original's pictures only.
    An ad whose combination is no longer in the ideas stays, for ``present`` and ``ads_not_exportable`` to judge."""
    combos, first = {c.id: c for c in doc.combinations}, original_of(doc)
    return [ad for ad in ads if (c := combos.get(ad.combination_id)) is None
            or first[(c.angle_id, c.expression_id)] == c.id]


def frozen_images(session, ctx, row) -> list[tuple[str, str]]:
    """(combination id, image) of each ad a round was frozen with, in the order they were put in."""
    links = sorted(workflow.scoped(session, ctx, Reuse, round_id=row.id), key=lambda link: (link.created_at, link.id))
    return [(link.combination_id, link.asset_version_id) for link in links if (link.source_json or {}).get("kind") == IDEAS]


def group_item(title: str, ads, *, expression: bool) -> dict:
    """A group in the shape of ``ad_test_plans.subjects``: its name, claim (and way of telling), combinations and images."""
    return {"title": title, "angle_id": ads[0].angle_id, "expression_id": ads[0].expression_id if expression else None,
            "combination_ids": list(dict.fromkeys(ad.combination_id for ad in ads)),
            "asset_version_ids": [ad.asset_version_id for ad in ads]}


def element_items(doc: Ideas, original, passed, element: str) -> list[dict]:
    """An elements round's groups (design §5.7): the original first -- ``original_pictures``, those still in the
    ideas -- then, in the ideas' order, one group per other combination of the same claim and way of telling whose
    ``elements`` names ``element``, with all its passed images. Without an original still in the ideas there are
    no groups."""
    text = plans.LADDER_TEXT[doc.strategy_language]["elements"]
    combos = {c.id: c for c in doc.combinations}
    kept = present(doc, original)
    if not kept:
        return []
    claim, taken = (kept[0].angle_id, kept[0].expression_id), {ad.combination_id for ad in original}
    versions: dict[str, list] = {}
    for ad in present(doc, passed):
        if ((ad.angle_id, ad.expression_id) == claim and ad.combination_id not in taken
                and combos[ad.combination_id].elements.get(element)):
            versions.setdefault(ad.combination_id, []).append(ad)
    order = list(combos)
    return [group_item(text["original"], kept, expression=True)] + [
        group_item(text["version"].format(element=text["element"][element], value=combos[cid].elements[element]),
                   versions[cid], expression=True) for cid in sorted(versions, key=order.index)]


def original_pictures(session, ctx, ideas_row, doc: Ideas | None, held, won) -> SimpleNamespace:
    """The original of an elements step and its pictures (#321, design §5.7), one answer for the elements quote, the
    version drafts and the elements round.

    The original is the first ad of the way of telling that won ``held`` (the latest ways-of-telling round), in the
    ideas as they are now (``original_of``): versions are added after it and copy what they keep from it
    (``ideas.start_addition``), and only its pictures are edited into theirs (``ideas.generation_drafts``). Its
    pictures are the winning group's pictures as ``held`` was frozen with them, in the order they were put in, whose
    combination is the original. A ways round carries originals only (``originals``, #334); one frozen before that
    may also hold a version's pictures in the same group, never as the original.

    ``combination_id``: the original (None when the ideas no longer hold that way of telling); ``images``: its
    pictures as frozen; ``ads``: (image, recipe) of those still ads of the ideas, in the same order."""
    way = next(c for c in held.snapshot_json["plan"]["combinations"] if c["id"] == won["combination_ids"][0])
    original = original_of(doc).get((way["angle_id"], way["expression_id"])) if doc is not None else None
    images = [image for cid, image in frozen_images(session, ctx, held) if cid == original and cid in won["combination_ids"]]
    known = {version.id: (version, recipe) for version, recipe in ideas.project_ads(session, ctx, ideas_row)} if images else {}
    return SimpleNamespace(combination_id=original, images=images, ads=[known[image] for image in images if image in known])


def winning_ways(session, ctx, rows):
    """The latest ways-of-telling round with a winner, and its winning group as read; ``(None, None)`` without one."""
    for row in reversed(rows):
        if row.snapshot_json["plan"]["stage"] != "match_expressions":
            continue
        _, read = ladder.evaluated(session, ctx, row)
        won = next((g for g in (read["groups"] if read else []) if g["outcome"] == "won"), None)
        if won is not None:
            return row, won
    return None, None


def winning_claim(now) -> str:
    """The claim that won the latest round: its won group's first combination's ``angle_id`` in the round's frozen plan."""
    won = next(g for g in now.read["groups"] if g["outcome"] == "won")
    angle_of = {c["id"]: c["angle_id"] for c in now.row.snapshot_json["plan"]["combinations"]}
    return angle_of[won["combination_ids"][0]]


def grouped(session, ctx, now, ideas_row, doc: Ideas, answers) -> SimpleNamespace:
    """The next round's groups (``items``, in the shape of ``ad_test_plans.subjects``) and every ad it carries
    (``kept``, with ``pairs`` of image and recipe): the groups' first, then any of a claim or combination taken out
    of the ideas since. A rerun and an elements round's original carry the images their round was frozen with;
    those no longer passed are ``not_passed``. ``reason`` is ``no_new_claims`` or ``ads_not_passed`` when either
    stops the round.

    - ``expressions``: each way of telling the winning claim, with its original's passed images;
    - ``new_claims``: each claim with passed images that no claims round of the test has had, the claims the user
      adds back (``answers.claim_ids``: each one an earlier claims round had, still in the ideas with passed
      images, else ``ladder_claim_not_retestable``, 409) and the latest round's best two claims, with their
      originals' passed images; ``no_new_claims`` without a claim new to the test or added back;
    - ``rerun_top_two``: the latest round's best two groups, as it froze them (names, combinations, images);
    - ``elements``: ``element_items`` of the latest ways-of-telling round's winner, its original
      ``original_pictures``.

    ``expressions`` and ``new_claims`` count and carry ``originals`` only (#334): a version's images wait for an
    elements round."""
    passed_pairs = ideas_qc.passed_ads(session, ctx, ideas_row)
    passed = [ad_tests.kept_ad(*pair) for pair in passed_pairs]
    pairs = {pair[0].id: pair for pair in passed_pairs}
    plan = now.row.snapshot_json["plan"]
    angle_of = {c["id"]: c["angle_id"] for c in plan["combinations"]}
    reason, not_passed = None, []
    if answers.kind in ("expressions", "new_claims"):
        firsts = originals(doc, passed)
        if answers.kind == "expressions":
            claims = {winning_claim(now)}
        else:
            tested = {c["angle_id"] for r in now.rows if r.snapshot_json["plan"]["stage"] == "screen_angles"
                      for c in r.snapshot_json["plan"]["combinations"]}
            # A claim taken out of the ideas is never a new claim, so its images stay out of the round.
            with_ads = {ad.angle_id for ad in firsts} & {a.id for a in doc.angles}
            fresh, back = with_ads - tested, set(answers.claim_ids)
            refused = sorted(back - (with_ads & tested))
            if refused:  # only a claim an earlier claims round had comes back, and only with passed images
                raise service.MarketingError(
                    "ladder_claim_not_retestable", "只有这个测试比过、还在广告想法里、有通过质检的图的主张才能加回来。",
                    409, params={"claim_ids": refused})
            reason = None if fresh or back else "no_new_claims"
            claims = fresh | back | {angle_of[g["combination_ids"][0]] for g in plan["groups"]
                                     if g["id"] in now.read["top_two"]}
        carried = [ad for ad in firsts if ad.angle_id in claims]
        items = plans.subjects(doc, present(doc, carried), "expressions" if answers.kind == "expressions" else "claims")
    else:
        known = {version.id: (version, recipe) for version, recipe in ideas.project_ads(session, ctx, ideas_row)}
        if answers.kind == "rerun_top_two":
            held_round, groups = now.row, [g for gid in now.read["top_two"] for g in plan["groups"] if g["id"] == gid]
            frozen = frozen_images(session, ctx, held_round)
            # Each group's images in the order of its frozen combinations, then as they were put in.
            held = [[image for cid in g["combination_ids"] for combination, image in frozen if combination == cid]
                    for g in groups]
        else:
            held_round, won = winning_ways(session, ctx, now.rows)
            held = [original_pictures(session, ctx, ideas_row, doc, held_round, won).images] if won is not None else []
        not_passed = [image for images in held for image in images if image not in pairs]
        reason = "ads_not_passed" if not_passed else None
        held_ads = [[ad_tests.kept_ad(*known[image]) for image in images if image in known] for images in held]
        pairs = {**known, **pairs}
        if answers.kind == "rerun_top_two":
            by_ways = held_round.snapshot_json["plan"]["stage"] == "match_expressions"
            items = [group_item(g["name"], present(doc, ads), expression=by_ways)
                     for g, ads in zip(groups, held_ads) if present(doc, ads)]
            carried = [ad for ads in held_ads for ad in ads]
        else:
            original = held_ads[0] if held_ads else []
            items = element_items(doc, original, passed, answers.element)
            versions = {image for item in items[1:] for image in item["asset_version_ids"]}
            carried = original + [ad for ad in passed if ad.asset_version_id in versions]
    by_id = {ad.asset_version_id: ad for ad in carried}
    grouped_ids = [image for item in items for image in item["asset_version_ids"]]
    kept = [by_id[image] for image in grouped_ids] + [ad for ad in carried if ad.asset_version_id not in set(grouped_ids)]
    return SimpleNamespace(items=items, pairs=[pairs[ad.asset_version_id] for ad in kept], kept=kept,
                           not_passed=not_passed, reason=reason)
