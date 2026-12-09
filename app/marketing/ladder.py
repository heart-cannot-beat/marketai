"""Ladder tests (#318, ADR 0020, test-ladder design): one test that runs claims, then ways of telling, then elements.

A test project is a ladder test when ``MarketingProjectRecord.ladder_json`` is set (``flow = "ads_test"`` only). It
is written when the test starts and never changed. This module holds the rules every round of a ladder shares: how
each round is judged (E5) and what the three rounds are estimated to cost (E12).
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from .ad_test_plans import money
from .workflow_contracts import MIN_ADDS_TO_CART, EvaluationProtocol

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
