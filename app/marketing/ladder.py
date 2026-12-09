"""Ladder tests (#318, ADR 0020, test-ladder design): one test that runs claims, then ways of telling, then elements.

A test project is a ladder test when ``MarketingProjectRecord.ladder_json`` is set (``flow = "ads_test"`` only). It
is written when the test starts and never changed. This module holds the rules every round of a ladder shares: how
each round is judged (E5) and what the three rounds are estimated to cost (E12).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, replace
from decimal import Decimal
from types import SimpleNamespace

from . import service
from .ad_test_plans import money
from .evaluation import LOWER_IS_BETTER
from .workflow_contracts import MIN_ADDS_TO_CART, EvaluationProtocol, min_adds_to_cart

#: An order costs about this many adds to cart; the first two rounds judge by the target cost divided by it.
ADDS_PER_ORDER = 4
ROUND_TWO_EXPRESSIONS = 4
ROUND_THREE_VERSIONS = 3
#: What a click-through rate has to reach when adds to cart are not recorded.
CTR_REFERENCE = Decimal("0.01")
QUOTE_VERSION = "marketing-ladder-quote-v1"
COMPARES = {"screen_angles": "claims", "match_expressions": "expressions", "optimize_elements": "elements"}
ORDERS_PER_GROUP = EvaluationProtocol().min_purchases
ONE_DAY_CLICK, SEVEN_DAY_CLICK = "1d_click", "7d_click_1d_view"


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


def quote(session, ctx, ideas_row, answers) -> dict:
    """``MarketingLadderQuote``: what the claims round of these ideas' passed ads compares, whether the money is
    enough, what the three rounds cost and when the first result is due. Reads only.

    ``available`` is false, with the first of these, when: the ideas are not ready (``ideas_not_ready``), no ad
    has passed (``no_passed_ads``), the passed ads make one claim only (``passed_claims_too_few``), a passed ad may not
    be exported (``ads_not_exportable``, each named), passed ads mix Controlled Mock and real ones
    (``passed_ads_execution_mixed``), a real round would start in the past (``start_date_past``), there is no
    landing page (``landing_page_required``), the plan fails a confirming check (``plan_invalid``, named in
    ``plan_error``) or the check cannot be admitted (``checks_unavailable``)."""
    return quoted(session, ctx, ideas_row, answers)[0]


def quoted(session, ctx, ideas_row, answers):
    """The quote, and what starting takes from it: the passed ads with their images and recipes (``pairs``,
    ``kept``), the plan, the round to freeze and the three rounds' estimate. Starting runs this same computation,
    so the hash it confirms covers exactly what it starts."""
    from pydantic import ValidationError
    from . import ad_test_plans as plans, ad_tests, ideas_export, ideas_qc
    from .ideas_contracts import Ideas
    from .workflow_contracts import FreezeRound
    service.ensure_active(session, ctx)
    rules = round_rules("screen_angles", adds_to_cart_tracked=answers.adds_to_cart_tracked, target_cost=answers.target_cost)
    protocol = rules.protocol
    ready = ideas_row.state == "ideas_ready" and bool(ideas_row.ideas_json)
    pairs = ideas_qc.passed_ads(session, ctx, ideas_row) if ready else []
    passed = [ad_tests.kept_ad(version, recipe) for version, recipe in pairs]
    claims = len({ad.angle_id for ad in passed})
    reason, plan_error, refused = None, None, []
    if not ready:
        reason = "ideas_not_ready"
    elif not passed:
        reason = "no_passed_ads"
    elif claims < 2:
        reason = "passed_claims_too_few"
    else:
        statuses = ideas_export.statuses(session, ctx, ideas_row, pairs)
        refused = [{"asset_version_id": ad.asset_version_id, **{k: statuses[ad.asset_version_id][k] for k in ("status", "reasons")}}
                   for ad in passed if statuses[ad.asset_version_id]["status"] != "exportable"]
        reason = "ads_not_exportable" if refused else None
    modes = {ad.execution_mode for ad in passed}
    if reason is None and len(modes) > 1:
        reason = "passed_ads_execution_mixed"
    mode = next(iter(modes)) if len(modes) == 1 else None

    delivery = ad_tests._delivery(session, ctx, ideas_row, answers, protocol)
    if reason is None and mode == "byok" and delivery.start < delivery.today:  # a real round's rules are set before it starts
        reason = "start_date_past"
    if reason is None and not delivery.landing:
        reason = "landing_page_required"
    estimated = estimate(claims, answers.target_cost, answers.duration_days, adds_to_cart_tracked=answers.adds_to_cart_tracked)
    default_budget = Decimal(estimated["media_budget"])
    conditions = replace(delivery.conditions, media_budget=answers.media_budget or default_budget)

    try:
        doc = Ideas.model_validate(ideas_row.ideas_json) if passed else None
    except ValueError:  # stored ideas a later contract no longer reads: their ads are not exportable either
        doc = None
    # A passed ad of a claim or ad taken out of the ideas since (it needs making again) is not a compared object.
    present = doc is not None and all(ad.angle_id in {a.id for a in doc.angles}
                                      and ad.combination_id in {c.id for c in doc.combinations} for ad in passed)
    items = plans.subjects(doc, passed, "claims") if passed and present else []
    share = plans.estimate(len(items), answers.round_budget, answers.target_cost / ADDS_PER_ORDER, protocol,
                           need=MIN_ADDS_TO_CART) if items else None
    plan = freeze = None
    if reason is None:
        try:
            plan = plans.build_claims_round_plan(ideas_row, passed, answers, conditions, rules)
            plans.check_plan(ideas_row, plan)
            freeze = FreezeRound(start_date=delivery.start, end_date=delivery.end, account_timezone=delivery.timezone,
                                 execution_mode=mode, protocol=protocol, attribution_window=rules.attribution_window)
        except ValidationError as exc:
            reason, plan_error, plan = "plan_invalid", exc.errors()[0]["type"], None
        except service.MarketingError as exc:
            reason, plan_error, plan = "plan_invalid", exc.code, None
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
    from .ad_test_schedule import STATUS, remaining_purchases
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
        if compared and g is not best and best is not None and None not in (
                g["interval_low"], g["interval_high"], best["interval_low"], best["interval_high"]):
            worse = (Decimal(g["interval_low"]) > Decimal(best["interval_high"]) if lower
                     else Decimal(g["interval_high"]) < Decimal(best["interval_low"]))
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
            return max(0, math.ceil(Decimal(min_adds_to_cart(protocol)) - Decimal(item["totals"].get("adds_to_cart") or 0)))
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
    return {"result": outcome_of, "relative_status": result["relative_status"],
            "why_not_separated": why_not_separated(protocol, result["relative_status"], found),
            "limitations": result["limitations"], "groups": groups,
            "top_two": [g["id"].removeprefix("group:") for g in estimated[:2]]}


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
