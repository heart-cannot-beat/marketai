"""Ladder tests (#318, ADR 0020, test-ladder design): one test that runs claims, then ways of telling, then elements.

A test project is a ladder test when ``MarketingProjectRecord.ladder_json`` is set (``flow = "ads_test"`` only). It
is written when the test starts and never changed. This module holds the rules every round of a ladder shares: how
each round is judged (E5) and what the three rounds are estimated to cost (E12).
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from decimal import Decimal
from types import SimpleNamespace

from . import service
from .ad_test_plans import money
from .evaluation import LOWER_IS_BETTER
from .workflow_contracts import MIN_ADDS_TO_CART, EvaluationProtocol

#: An order costs about this many adds to cart; the first two rounds judge by the target cost divided by it.
ADDS_PER_ORDER = 4
ROUND_TWO_EXPRESSIONS = 4
#: How many pictures each way of telling gets before the ways of telling are compared (#317).
IMAGES_PER_WAY = 2
ROUND_THREE_VERSIONS = 3
#: What a click-through rate has to reach when adds to cart are not recorded.
CTR_REFERENCE = Decimal("0.01")
QUOTE_VERSION = "marketing-ladder-quote-v1"
ROUND_QUOTE_VERSION = "marketing-ladder-round-quote-v1"
COMPARES = {"screen_angles": "claims", "match_expressions": "expressions", "optimize_elements": "elements"}
ORDERS_PER_GROUP = EvaluationProtocol().min_purchases
ONE_DAY_CLICK, SEVEN_DAY_CLICK = "1d_click", "7d_click_1d_view"
#: The close reason of a round a ladder test closes itself when its next round starts; the public close never takes it.
NEXT_ROUND = "next_round"


@dataclass(frozen=True)
class RoundRules:
    metric: str
    threshold: Decimal
    attribution_window: str
    protocol: EvaluationProtocol


def is_ladder(test) -> bool:
    return test.flow == "ads_test" and test.ladder_json is not None


def by_orders(snapshot: dict) -> bool:
    """Whether a frozen round is judged by orders (cost per order), as an elements round and every step-2 test is."""
    return snapshot["plan"]["rules"]["business_metric"] == "cpa"


def round_rules(stage: str, *, adds_to_cart_tracked: bool, target_cost: Decimal) -> RoundRules:
    if stage not in COMPARES:
        raise ValueError(f"not a ladder stage: {stage}")
    if stage == "optimize_elements":
        return RoundRules("cpa", target_cost, SEVEN_DAY_CLICK, EvaluationProtocol())
    if adds_to_cart_tracked:
        return RoundRules("cost_per_add_to_cart", target_cost / ADDS_PER_ORDER, ONE_DAY_CLICK,
                          EvaluationProtocol(attribution_lag_days=2, min_adds_to_cart=MIN_ADDS_TO_CART))
    return RoundRules("ctr", CTR_REFERENCE, ONE_DAY_CLICK, EvaluationProtocol(attribution_lag_days=2))


def estimate(claims: int, target_cost: Decimal, duration_days: int, *, adds_to_cart_tracked: bool) -> dict:
    """Each round runs every group to its minimum (adds to cart, then orders) at the estimated cost of one."""
    add_cost = target_cost / ADDS_PER_ORDER
    shape = ((1, "screen_angles", claims, add_cost, MIN_ADDS_TO_CART),
             (2, "match_expressions", ROUND_TWO_EXPRESSIONS, add_cost, MIN_ADDS_TO_CART),
             (3, "optimize_elements", ROUND_THREE_VERSIONS, target_cost, ORDERS_PER_GROUP))
    rounds, total = [], Decimal(0)
    for ordinal, stage, groups, unit_cost, needed in shape:
        rules = round_rules(stage, adds_to_cart_tracked=adds_to_cart_tracked, target_cost=target_cost)
        budget = groups * needed * unit_cost
        total += budget
        rounds.append({"ordinal": ordinal, "compares": COMPARES[stage], "groups": groups, "metric": rules.metric,
                       "attribution_window": rules.attribution_window, "budget": money(budget),
                       "days_to_result": duration_days + rules.protocol.attribution_lag_days + 1})
    return {"cost_per_add_to_cart": money(add_cost), "rounds": rounds, "media_budget": money(total)}


def quote_hash(ideas_revision: int, passed, answers, conditions: dict, checks: dict, protocol, plan, estimate: dict) -> str:
    """What starting the ladder must still match: the ideas' revision, each passed ad and the intent its image was
    made from, the four answers, the conditions after the defaults, the check maximum, the protocol, the plan
    written from them and the three rounds' estimate."""
    return service.digest([QUOTE_VERSION, ideas_revision, sorted([ad.asset_version_id, ad.intent_hash] for ad in passed),
                           answers.model_dump(mode="json"), conditions, checks, protocol.model_dump(mode="json"), plan,
                           estimate])


def round_quote_hash(test_revision: int, ideas_revision: int | None, ads, answers, conditions: dict, checks: dict,
                     protocol, plan, cap: dict) -> str:
    """What starting the next round must still match (#320): the test's and the ideas' revisions, each ad of the
    round and the intent its image was made from, the answers (the claims added back in any order), the conditions
    after the first round's (with the start date and time zone), the check maximum, the protocol, the plan written
    from them and the cap then in effect (total budget, rounds, spent)."""
    return service.digest([ROUND_QUOTE_VERSION, test_revision, ideas_revision,
                           sorted([ad.asset_version_id, ad.intent_hash] for ad in ads),
                           {**answers.model_dump(mode="json"), "claim_ids": sorted(set(answers.claim_ids))},
                           conditions, checks, protocol.model_dump(mode="json"), plan,
                           {key: cap[key] for key in ("media_budget", "max_small_rounds", "spent")}])


def quote(session, ctx, ideas_row, answers) -> dict:
    """``MarketingLadderQuote``: what the claims round of these ideas' passed ads compares, whether the money is
    enough, what the three rounds cost and when the first result is due. Reads only.

    The round carries each way of telling's original only (``ladder_rounds.originals``, #334): a passed version
    waits for an elements round and is counted nowhere here.

    ``available`` is false, with the first of these, when: the ideas are not ready (``ideas_not_ready``), no ad
    has passed (``no_passed_ads``), the passed ads make one claim only (``passed_claims_too_few``), a passed ad may not
    be exported (``ads_not_exportable``, each named), passed ads mix Controlled Mock and real ones
    (``passed_ads_execution_mixed``), a real round would start in the past (``start_date_past``), there is no
    landing page (``landing_page_required``), the plan fails a confirming check (``plan_invalid``, named in
    ``plan_error``) or the check cannot be admitted (``checks_unavailable``)."""
    return quoted(session, ctx, ideas_row, answers)[0]


def quoted(session, ctx, ideas_row, answers):
    """The quote, and what starting takes from it: the passed originals with their images and recipes (``pairs``,
    ``kept``), the plan, the round to freeze and the three rounds' estimate. Starting runs this same computation,
    so the hash it confirms covers exactly what it starts."""
    from . import ad_test_plans as plans, ad_tests, ideas_qc, ladder_rounds
    from .ideas_contracts import Ideas
    from .workflow_contracts import FreezeRound
    service.ensure_active(session, ctx)
    rules = round_rules("screen_angles", adds_to_cart_tracked=answers.adds_to_cart_tracked, target_cost=answers.target_cost)
    protocol = rules.protocol
    ready = ideas_row.state == "ideas_ready" and bool(ideas_row.ideas_json)
    pairs = ideas_qc.passed_ads(session, ctx, ideas_row) if ready else []
    passed = [ad_tests.kept_ad(version, recipe) for version, recipe in pairs]
    try:
        doc = Ideas.model_validate(ideas_row.ideas_json) if passed else None
    except ValueError:  # stored ideas a later contract no longer reads: their ads are not exportable either
        doc = None
    if doc is not None:  # each way of telling brings its original's pictures; a version waits for elements (#334)
        firsts = {ad.asset_version_id for ad in ladder_rounds.originals(doc, passed)}
        pairs = [pair for pair in pairs if pair[0].id in firsts]
        passed = [ad for ad in passed if ad.asset_version_id in firsts]
    claims = len({ad.angle_id for ad in passed})
    reason, plan_error, refused = None, None, []
    if not ready:
        reason = "ideas_not_ready"
    elif not passed:
        reason = "no_passed_ads"
    elif claims < 2:
        reason = "passed_claims_too_few"
    else:
        refused = ad_tests.not_exportable(session, ctx, ideas_row, pairs, passed)
        reason = "ads_not_exportable" if refused else None
    mode, mixed = ad_tests.one_mode(passed)
    if reason is None and mixed:
        reason = "passed_ads_execution_mixed"

    delivery = ad_tests.delivery(session, ctx, ideas_row, answers, protocol)
    if reason is None and mode == "byok" and delivery.start < delivery.today:  # a real round's rules are set before it starts
        reason = "start_date_past"
    if reason is None and not delivery.landing:
        reason = "landing_page_required"
    estimated = estimate(claims, answers.target_cost, answers.duration_days, adds_to_cart_tracked=answers.adds_to_cart_tracked)
    default_budget = Decimal(estimated["media_budget"])
    conditions = replace(delivery.conditions, media_budget=answers.media_budget or default_budget)

    # A passed ad of a claim or ad taken out of the ideas since (it needs making again) is not a compared object.
    present = doc is not None and all(ad.angle_id in {a.id for a in doc.angles}
                                      and ad.combination_id in {c.id for c in doc.combinations} for ad in passed)
    items = plans.subjects(doc, passed, "claims") if passed and present else []
    share = plans.estimate(len(items), answers.round_budget, answers.target_cost / ADDS_PER_ORDER, protocol,
                           need=MIN_ADDS_TO_CART) if items else None
    plan = freeze = None
    if reason is None:
        def build():
            plan = plans.build_claims_round_plan(ideas_row, passed, answers, conditions, rules)
            plans.check_plan(ideas_row, plan)
            return plan
        plan, freeze, reason, plan_error = ad_tests.written(build, lambda _plan: FreezeRound(
            start_date=delivery.start, end_date=delivery.end, account_timezone=delivery.timezone, execution_mode=mode,
            protocol=protocol, attribution_window=rules.attribution_window))
    checks = ad_tests.checks_quote(session, ctx, mode or "byok", len(passed))
    if reason is None and not checks["available"]:
        reason = "checks_unavailable"
    resolved = {**plans.as_dict(conditions), "account_timezone": delivery.timezone, "start_date": delivery.start.isoformat(),
                "attribution_window": rules.attribution_window, "execution_mode": mode}
    digest = quote_hash(ideas_row.revision, passed, answers, resolved, checks, protocol,
                        plan.model_dump(mode="json") if plan else None, estimated)
    made = SimpleNamespace(pairs=pairs, kept=passed, plan=plan, freeze=freeze, estimate=estimated)
    question = plans.LADDER_TEXT[doc.strategy_language]["question"][rules.metric].format(n=len(items)) if items else None
    return {"available": reason is None, "unavailable_reason": reason, "plan_error": plan_error,
            "not_exportable": refused, "ideas_revision": ideas_row.revision, "execution_mode": mode,
            "question": question, "limitations": list(plan.limitations) if plan else [],
            "subjects": [{"angle_id": item["angle_id"], "title": item["title"], "combination_ids": item["combination_ids"],
                          "asset_version_ids": item["asset_version_ids"], "budget": share["budget"],
                          "expected_adds_to_cart": share["expected_orders"]} for item in items],
            "target_cost": money(answers.target_cost), "round_budget": money(answers.round_budget),
            "currency": conditions.currency, "duration_days": answers.duration_days,
            "adds_to_cart_tracked": answers.adds_to_cart_tracked, "metric": rules.metric,
            "min_adds_to_cart": MIN_ADDS_TO_CART if answers.adds_to_cart_tracked else None,
            "estimated_cost_per_add_to_cart": estimated["cost_per_add_to_cart"],
            "tier": share["tier"] if share else None, "needed_budget": share["needed_budget"] if share else None,
            "suggested_subjects": share["suggested_subjects"] if share else None,
            "rounds": estimated["rounds"], "media_budget": money(conditions.media_budget),
            "default_media_budget": money(default_budget), "max_small_rounds": conditions.max_small_rounds,
            "start_date": delivery.start, "end_date": delivery.end, "conclusion_date": delivery.conclusion,
            "account_timezone": delivery.timezone, "attribution_window": rules.attribution_window,
            "attribution_lag_days": protocol.attribution_lag_days, "landing_page": delivery.landing,
            "landing_page_source": ("answer" if answers.landing_page else "product_link") if delivery.landing else None,
            "checks": {key: checks[key] for key in ("available", "unavailable_reason", "quantity", "maximum_cost", "currency")},
            "quote_hash": digest}, made


def package_terms(snapshot: dict) -> dict:
    """What a ladder round's ad package says about setting it up in Meta (the manifest's ``ladder`` key)."""
    plan = snapshot["plan"]
    return {"compares": COMPARES[plan["stage"]], "groups": len(plan["groups"]),
            "metric": plan["rules"]["business_metric"], "attribution_window": snapshot["attribution_window"]}


def whole(value) -> str | None:
    """A count with no trailing zeros, or None when the evaluation has none."""
    return None if value is None else format(Decimal(value).normalize(), "f")


def why_not_separated(protocol: dict, relative_status: str, groups: list[dict]) -> str | None:
    """Why the groups were not told apart, in the order the evaluation itself checks."""
    if relative_status == "no_clear_difference":
        return "overlapping"
    if relative_status != "insufficient":
        return None
    if any(g["business_status"] == "insufficient" for g in groups):
        return "short_of_data"
    if any("degenerate_daily_uncertainty" in g["reason_codes"] for g in groups):
        return "unsteady_daily_numbers"
    spends = [Decimal(g["totals"]["spend"]) for g in groups]
    if spends and (min(spends) <= 0 or max(spends) / min(spends) > Decimal(str(protocol["max_spend_ratio"]))):
        return "uneven_spend"
    return "observational" if protocol["allocation"] == "observational" else None


def outcomes(inputs: dict, result: dict) -> dict | None:
    """Each group of a mature evaluation as won, lost, retry_later or not_yet, read from the evaluation only; None
    until the evaluation is mature. Nothing is stored: a re-evaluated round is classified again."""
    from .ad_test_schedule import STATUS, remaining_adds_to_cart, remaining_purchases
    if not result["mature"]:
        return None
    metric, snapshot = result["metric"], inputs["snapshot"]
    lower, protocol = metric in LOWER_IS_BETTER, snapshot["protocol"]
    items = result["results"]
    found = [g for g in items if g["kind"] == "group"]
    compared = result["relative_status"] not in ("insufficient", "not_compared")
    sign = 1 if lower else -1
    estimated = sorted((g for g in found if g["estimate"] is not None), key=lambda g: sign * Decimal(g["estimate"]))
    best = estimated[0] if estimated else None

    def outcome(g: dict) -> str:
        if g["business_status"] == "insufficient":
            return "not_yet"
        if compared and g["id"] in result["relative_group_ids"]:
            return "won"
        if compared and g is not best and best is not None:
            bounds = (g["interval_low"], best["interval_high"]) if lower else (g["interval_high"], best["interval_low"])
            if None not in bounds:
                worse = Decimal(bounds[0]) > Decimal(bounds[1]) if lower else Decimal(bounds[0]) < Decimal(bounds[1])
                if worse:
                    return "lost"
        return "retry_later"

    adds_round = metric == "cost_per_add_to_cart"
    orders_round = metric == "cpa"

    def numbers(item: dict) -> dict:
        totals = item["totals"]
        return {"spend": money(Decimal(totals["spend"])),
                "adds_to_cart": whole(totals.get("adds_to_cart")) if adds_round else None,
                "purchases": whole(totals.get("purchases")) if orders_round else None,
                "estimate": item["estimate"]}

    def remaining(item: dict) -> int | None:
        if adds_round:
            return remaining_adds_to_cart(protocol, item["totals"].get("adds_to_cart"))
        if orders_round:
            return remaining_purchases(protocol["min_purchases"], item["totals"]["purchases"])
        return None

    versions = {e["entry_id"]: e["asset_version_id"] for e in inputs["entries"]}
    assets = {tuple(i["entry_ids"]): i for i in items if i["kind"] == "asset"}
    combinations = {g["id"]: g["combination_ids"] for g in snapshot["plan"]["groups"]}
    groups = []
    for g in found:
        gid = g["id"].removeprefix("group:")
        groups.append({
            "id": gid, "label": g["label"], "combination_ids": combinations.get(gid, []), "outcome": outcome(g),
            "goal": STATUS[g["business_status"]] if orders_round else None, **numbers(g),
            "interval_low": g["interval_low"], "interval_high": g["interval_high"], "remaining": remaining(g),
            "reason_codes": g["reason_codes"],
            "ads": [{"asset_version_id": versions[entry], **numbers(assets[(entry,)])}
                    for entry in g["entry_ids"] if (entry,) in assets]})
    if orders_round:
        outcome_of = "passed" if any(g["business_status"] == "passes" for g in found) else "none_passed"
    else:
        outcome_of = "winner" if any(g["outcome"] == "won" for g in groups) else "no_conclusion"

    def raw(item: dict) -> Decimal | None:
        """A group's own numbers without an estimate: spend per add or per order, or clicks per impression."""
        totals = item["totals"]
        top, bottom = ((totals.get("clicks"), totals.get("impressions")) if metric == "ctr"
                       else (totals["spend"], totals.get("adds_to_cart" if adds_round else "purchases")))
        if top is None or bottom is None or Decimal(bottom) == 0:
            return None
        return Decimal(top) / Decimal(bottom)

    # The best two groups that did not lose (L5 ruling 2): those with an estimate first, by it; then those short of
    # data by their own numbers, a group with nothing to divide by left out.
    short = [(raw(g), g) for g in found if g["estimate"] is None and outcome(g) != "lost"]
    ranked = [g for g in estimated if outcome(g) != "lost"] + [
        g for _, g in sorted(((value, g) for value, g in short if value is not None), key=lambda pair: sign * pair[0])]
    return {"result": outcome_of, "relative_status": result["relative_status"],
            "why_not_separated": why_not_separated(protocol, result["relative_status"], found),
            "limitations": result["limitations"], "groups": groups,
            "top_two": [g["id"].removeprefix("group:") for g in ranked][:2]}


def next_steps(latest: dict) -> tuple[list[str], str | None]:
    """What may follow the latest round, and which step is recommended."""
    if latest["state"] == "closed":
        return [], None
    if latest["result"] is None or not latest["current"]:
        return ["end"], None
    compares = latest["compares"]
    if compares == "elements":
        return ["elements", "end"], None
    if latest["result"] == "winner":
        step = {"claims": "expressions", "expressions": "elements"}[compares]
        return [step, "end"], step
    steps = []
    if len(latest["top_two"]) == 2:
        steps.append("rerun_top_two")
    if compares == "claims":
        steps.append("new_claims")
    steps.append("end")
    return steps, None


def standing(rounds: list[dict]) -> dict:
    """What the whole test has found so far: orders-passed groups, else the latest winner's groups."""
    def stamped(row: dict, group: dict) -> dict:
        return {**group, "round_id": row["id"], "ordinal": row["ordinal"]}

    passed = [stamped(row, g) for row in rounds if row["compares"] == "elements" and row["result"] is not None
              for g in row["groups"] if g["goal"] == "meets_goal"]
    if passed:
        passed.sort(key=lambda g: (Decimal(g["estimate"]), g["ordinal"]))
        return {"kind": "passed_by_orders", "metric": "cpa", "groups": passed}
    winners = [row for row in rounds if row["compares"] in ("claims", "expressions") and row["result"] == "winner"]
    if winners:
        row = max(winners, key=lambda r: r["ordinal"])
        return {"kind": "leading", "metric": row["metric"],
                "groups": [stamped(row, g) for g in row["groups"] if g["outcome"] == "won"]}
    return {"kind": "none", "metric": None, "groups": []}


def evaluated(session, ctx, row):
    """A round's latest evaluation and what it says (``outcomes``); ``(None, None)`` without one, and the outcomes
    are None while the evaluation is not mature."""
    from .workflow import latest_evaluation
    evaluation = latest_evaluation(session, ctx, row)
    if evaluation is None:
        return None, None
    return evaluation, outcomes(evaluation.input_json, evaluation.result_json)


def orders_passed(session, ctx, test) -> bool:
    """Whether a group of any elements round of this test passed by orders (design §5.5, E10): the latest
    evaluation of each elements round, once mature, read as ``standing`` reads it (``outcomes``: ``passed`` when a
    group's ``business_status`` is ``passes``). An ad that met the goal on its own while its group did not does
    not count. Whether the numbers came from real delivery is the caller's to check."""
    from .workflow import scoped
    from .workflow_models import MarketingRoundRecord
    for row in scoped(session, ctx, MarketingRoundRecord, project_id=test.id):
        if COMPARES.get(row.snapshot_json["plan"]["stage"]) != "elements":
            continue
        _, read = evaluated(session, ctx, row)
        if read is not None and read["result"] == "passed":
            return True
    return False


def asset_only(session, ctx, test, row) -> bool:
    """Whether a ladder test's round may close as ``asset_only``, the test ending with only these ads (design §5.5,
    E10): its numbers come from real delivery (BYOK) and a group of any elements round of the test passed by orders
    (``orders_passed``). Read once the round's latest report is evaluated. "Stop here" closes with it when true,
    and the public close of a ladder round refuses ``asset_only`` when false."""
    return row.execution_mode == "byok" and orders_passed(session, ctx, test)


def latest(session, ctx, test) -> SimpleNamespace:
    """The test's rounds oldest first (``rows``), the latest (``row``) with its latest evaluation and what it says
    (``evaluation``, ``read``: None until mature), whether that evaluation still reads the round's latest report
    (``current``) and the keys ``next_steps`` reads (``view``). Unlike ``round_view`` it reads neither the ads
    changed since nor the quality-check list."""
    from .workflow import evaluation_current, scoped
    from .workflow_models import MarketingRoundRecord
    rows = sorted(scoped(session, ctx, MarketingRoundRecord, project_id=test.id), key=lambda r: r.ordinal)
    row = rows[-1]
    evaluation, read = evaluated(session, ctx, row)
    current = bool(evaluation) and evaluation_current(session, ctx, row, evaluation)
    view = {"state": row.state, "result": read["result"] if read else None, "current": current,
            "compares": COMPARES[row.snapshot_json["plan"]["stage"]], "top_two": read["top_two"] if read else []}
    return SimpleNamespace(rows=rows, row=row, evaluation=evaluation, read=read, current=current, view=view)


def limits(session, ctx, test, rounds) -> tuple[Decimal, int]:
    """The test's total media budget and maximum number of rounds: the highest of each over its raises -- a raise
    never lowers either (the table's ``raised`` check), so that is the latest raise, whatever order two raises in
    the same instant are read in --, else its first round's plan."""
    from sqlalchemy import select
    from .models import MarketingTestCapChangeRecord as Change
    changes = session.scalars(select(Change).where(Change.workspace_id == ctx.workspace_id,
                                                   Change.project_id == test.id)).all()
    if changes:
        return (max(Decimal(change.media_budget) for change in changes),
                max(change.max_small_rounds for change in changes))
    first = min(rounds, key=lambda r: r.ordinal).snapshot_json["plan"]
    return Decimal(first["media_budget"]), first["rules"]["max_small_rounds"]


def cap(session, ctx, test, rounds) -> dict:
    """What the test may spend and how many rounds it may use (see ``limits``), and what is left."""
    from .workflow import project_spend
    budget, limit = limits(session, ctx, test, rounds)
    spent = project_spend(session, ctx, rounds)
    return {"media_budget": money(budget), "max_small_rounds": limit, "spent": money(spent),
            "remaining_budget": money(max(Decimal(0), budget - spent)), "rounds_used": len(rounds),
            "remaining_rounds": max(0, limit - len(rounds))}


def qc_changed_after_start(session, ctx, test, row) -> list[dict]:
    """The round's ads from ads-first ideas that the quality check rejects now. They all passed when the round
    started, so a rejection now is one after the start; passing again takes the ad off the list."""
    from sqlalchemy import select
    from . import ideas, ideas_qc
    from .ad_test_progress import IDEAS_REUSE
    from .models import MarketingProjectRecord
    from .workflow_models import MarketingCreativeReuseRecord as Reuse
    links = [link for link in session.scalars(select(Reuse).where(
        Reuse.workspace_id == ctx.workspace_id, Reuse.round_id == row.id).order_by(Reuse.created_at, Reuse.id)).all()
        if (link.source_json or {}).get("kind") == IDEAS_REUSE]
    marks = {}
    for ideas_id in {link.source_json.get("ideas_project_id") or test.source_project_id for link in links}:
        ideas_row = session.scalar(select(MarketingProjectRecord).where(
            MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.id == ideas_id,
            MarketingProjectRecord.flow == ideas.FLOW))
        marks[ideas_id] = ideas_qc.current(session, ctx, ideas_row) if ideas_row is not None else {}
    found = []
    for link in links:
        mark = marks[link.source_json.get("ideas_project_id") or test.source_project_id].get(link.asset_version_id)
        if mark is not None and mark.decision == "rejected":
            found.append({"asset_version_id": link.asset_version_id, "reasons": list(mark.reasons_json),
                          "recorded_at": mark.created_at.isoformat()})
    return found


def round_view(session, ctx, test, row) -> dict:
    """``MarketingLadderRound``: one round with the outcome of its latest evaluation, if that is mature."""
    from . import ad_test_progress, ad_test_schedule
    from .workflow import evaluation_current
    snapshot = row.snapshot_json
    dates = ad_test_schedule.schedule(session, ctx, test, row)
    evaluation, read = evaluated(session, ctx, row)
    read = read or {"result": None, "relative_status": None, "why_not_separated": None, "limitations": [],
                    "groups": [], "top_two": []}
    return {"id": row.id, "ordinal": row.ordinal, "state": row.state,
            "compares": COMPARES[snapshot["plan"]["stage"]], "metric": snapshot["plan"]["rules"]["business_metric"],
            "attribution_window": snapshot["attribution_window"],
            **{key: dates[key] for key in ("start_date", "end_date", "effective_start_date", "effective_end_date",
                                           "result_date")},
            "evaluation_id": evaluation.id if evaluation else None,
            "evaluated_at": evaluation.created_at.isoformat() if evaluation else None,
            "current": bool(evaluation) and evaluation_current(session, ctx, row, evaluation), **read,
            "qc_changed_after_start": qc_changed_after_start(session, ctx, test, row),
            "changed_ads": ad_test_progress.changed_ads(session, ctx, test, row)}


def ensure_ladder(test) -> None:
    """A test that is not a ladder test is ``marketing_ladder_not_found`` (404) on every ladder path."""
    if not is_ladder(test):
        raise service.MarketingError("marketing_ladder_not_found", "这个测试不是按主张、讲法、元素一层一层往下比的测试。", 404)


def ladder_dict(session, ctx, test) -> dict:
    """``MarketingLadder``: a ladder test with each round's outcome, what may follow the latest, the cap and the
    standing. A test that is not a ladder test is ``marketing_ladder_not_found``."""
    from .workflow import scoped
    from .workflow_models import MarketingRoundRecord
    ensure_ladder(test)
    rows = sorted(scoped(session, ctx, MarketingRoundRecord, project_id=test.id), key=lambda r: r.ordinal)
    views = [round_view(session, ctx, test, row) for row in rows]
    latest, steps = rows[-1], next_steps(views[-1])
    return {"test_id": test.id, "revision": test.revision, "product_id": test.product_id,
            "source_project_id": test.source_project_id, "execution_mode": latest.execution_mode,
            "adds_to_cart_tracked": test.ladder_json["adds_to_cart_tracked"],
            "target_cost": test.ladder_json["target_cost"], "currency": rows[0].snapshot_json["plan"]["currency"],
            "rounds": views, "current_round_id": latest.id, "ended": latest.state == "closed",
            "next_steps": steps[0], "recommended_step": steps[1], "cap": cap(session, ctx, test, rows),
            "standing": standing(views)}


def claim_results(session, ctx, ideas_row) -> dict:
    """``MarketingClaimResults``: for each claim of these ideas, the claims rounds of its ladder tests that included
    it, newest test first, and each round's outcome (None while it has none). A claims round's group is one claim,
    named by the angle of the group's first combination."""
    from sqlalchemy import select
    from .ad_tests import FLOW
    from .models import MarketingProjectRecord
    from .workflow import scoped
    from .workflow_models import MarketingRoundRecord
    tests = session.scalars(select(MarketingProjectRecord).where(
        MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.flow == FLOW,
        MarketingProjectRecord.source_project_id == ideas_row.id, MarketingProjectRecord.ladder_json.is_not(None))
        .order_by(MarketingProjectRecord.created_at.desc(), MarketingProjectRecord.id.desc())).all()
    claims: dict[str, list[dict]] = {}
    for test in tests:
        for row in sorted(scoped(session, ctx, MarketingRoundRecord, project_id=test.id), key=lambda r: -r.ordinal):
            plan = row.snapshot_json["plan"]
            if plan["stage"] != "screen_angles":
                continue
            angle_of = {c["id"]: c["angle_id"] for c in plan["combinations"]}
            _, read = evaluated(session, ctx, row)
            outcome_of = {g["id"]: g["outcome"] for g in read["groups"]} if read else {}
            for group in plan["groups"]:
                claims.setdefault(angle_of[group["combination_ids"][0]], []).append(
                    {"test_id": test.id, "round_id": row.id, "ordinal": row.ordinal,
                     "outcome": outcome_of.get(group["id"])})
    return {"project_id": ideas_row.id, "claims": [{"angle_id": angle, "rounds": claims[angle]} for angle in sorted(claims)]}
