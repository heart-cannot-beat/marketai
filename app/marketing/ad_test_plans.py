"""The plan of a test of kept ads, written by template, and what such a test can show (ADR 0019 §2, #248).

Design §5.2 and §5.6. No AI call writes it: what the round compares follows the kept ads, the three answers
and the defaults the user changed go into the plan as they are, and the text items come from the two
templates below, in the ideas' strategy language. The plan must pass every check a confirmed plan-first plan
passes (``TestPlan`` and ``service.validate_plan(confirming=True)``); a plan they refuse is refused, never
loosened.

- Kept ads across two or more claims compare claims (``screen_angles``), one group per claim.
- Kept ads of one claim told two or more ways compare the ways of telling (``match_expressions``), one group each.
- One kept ad, or versions of one ad, are only checked against the goal (``confirm_combination`` with
  ``business_retest``; maintainer's decision on #248).

The combinations are the ideas' own, unchanged: the round freezes each kept ad with the combination its image was
made from (plan E4). Comparing claims, a claim kept with only one way of telling it makes the plan
``limited_expression_coverage`` and adds a limitation that names the claim (maintainer's decision on #248).

The numbers -- the budget each compared object gets, the orders that buys at the target cost, the three tiers and
the day of the result -- come from ``EvaluationProtocol()``'s defaults, the protocol the round freezes.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import date, timedelta
from decimal import ROUND_DOWN, ROUND_FLOOR, Decimal
from types import SimpleNamespace
from typing import TYPE_CHECKING, Literal

from . import service
from .contracts import TestPlan, Understanding
from .ideas_contracts import Ideas
from .plan_review import STYLE_LABEL

if TYPE_CHECKING:  # ``ladder`` imports ``money`` from here, so it is imported inside the function that needs it
    from .ladder import RoundRules

#: Bumped whenever what a quote covers or how its plan is written changes: an old quote then no longer starts a test.
QUOTE_VERSION = "marketing-test-quote-v1"
Comparison = Literal["claims", "expressions", "single"]
STAGES = {"claims": "screen_angles", "expressions": "match_expressions", "single": "confirm_combination"}
#: The defaults the user can change (design §5.2): the whole test is at most three rounds and three times the
#: first round's budget, in USD; the ad account's time zone is the browser's, else UTC.
MAX_SMALL_ROUNDS = 3
CURRENCY = "USD"
ATTRIBUTION_WINDOW = "7d_click_1d_view"
ACCOUNT_TIMEZONE = "UTC"
CENT = Decimal("0.01")


@dataclass(frozen=True)
class KeptAd:
    """One kept ad, as a test takes it: the image, the combination it was made from and that intent's hash."""
    asset_version_id: str
    combination_id: str
    angle_id: str
    expression_id: str
    intent_hash: str
    execution_mode: Literal["byok", "mock"]


@dataclass(frozen=True)
class Conditions:
    """The delivery conditions after the defaults: ``None`` keeps the template's default text."""
    audience: str
    landing_page: str
    offer: str | None = None
    placement: str | None = None
    currency: str = CURRENCY
    max_small_rounds: int = MAX_SMALL_ROUNDS
    media_budget: Decimal | None = None


TEXT = {
    "en-US": {
        "question": {
            "claims": "Which of these {n} buying claims brings orders at a cost per order of {target} {currency} or less?",
            "expressions": 'Which of these {n} ways of telling "{claim}" brings orders at a cost per order of {target} {currency} or less?',
            "single": "Does this ad bring orders at a cost per order of {target} {currency} or less?",
        },
        "changed": {
            "claims": "The buying claim each group of ads makes",
            "expressions": "The way each group of ads tells the same buying claim",
            "single": "Nothing is compared: this round checks one ad against the goal",
        },
        "allowed": {
            "claims": "Headline, body copy and picture follow each group's claim and its way of telling it",
            "expressions": "Headline, body copy and picture follow each group's way of telling the claim",
        },
        "held": ["Product", "Audience", "Placements", "Landing page", "Offer"],
        "held_split": "Budget split evenly across the groups",
        "subject": {"claims": "claim", "expressions": "way of telling", "single": "ad"},
        "scope": "The result covers these {n} ads only; ads that were not in this test stay unknown.",
        "coverage": 'The claim "{claim}" is tried with one way of telling it only; if it misses the goal, that does not show the claim itself does not work.',
        "tier": {
            "direction": "At the target cost the budget buys about {orders} orders per {subject}, fewer than the {need} a verdict needs: this round can show a direction only.",
            "rough": "At the target cost the budget buys about {orders} orders per {subject}, under half the {need} a verdict needs: this round gives a rough read only.",
        },
        "placement": "Meta Advantage+ placements (automatic)",
        "offer": "No promotion (regular price)",
        "baseline": "No baseline: each group is judged against the business goal (cost per order).",
        "allocation": {"split": "Equal budget for each group", "single": "The whole round budget goes to this ad"},
        "goal": "Orders at a cost per order of {target} {currency} or less.",
        "evidence": ("Before a verdict each {subject} needs at least {purchases} purchases, {clicks} clicks, {impressions} "
                     "impressions and {spend} {currency} of spend over at least {days} full days."),
        "schedule": "Run for {days} days from the start date, then wait {lag} days for attribution; the result is read the day after.",
        "stop": "Stop when this round's budget is spent or its {days} days end; no winner is called before the result.",
        "group": {"claims": "The kept ads that make this claim.", "expressions": "The kept ads that tell the claim this way.",
                  "single": "The kept ad checked against the goal."},
        "style": "Hold the visual look the kept ads were made with; nothing about the style is tested.",
    },
    "zh-CN": {
        "question": {
            "claims": "这 {n} 个主张里，哪个能以每单不高于 {target} {currency} 的成本带来订单？",
            "expressions": "主张“{claim}”的这 {n} 种讲法里，哪种能以每单不高于 {target} {currency} 的成本带来订单？",
            "single": "这张广告能不能以每单不高于 {target} {currency} 的成本带来订单？",
        },
        "changed": {
            "claims": "每组广告讲的主张",
            "expressions": "每组广告讲同一个主张的方式",
            "single": "这一轮不比较不同的广告，只看这张广告是否达标",
        },
        "allowed": {
            "claims": "标题、正文和画面跟着各组的主张和讲法变",
            "expressions": "标题、正文和画面跟着各组的讲法变",
        },
        "held": ["产品", "受众", "版位", "落地页", "优惠"],
        "held_split": "各组平均分配预算",
        "subject": {"claims": "主张", "expressions": "讲法", "single": "广告"},
        "scope": "结论只适用于这 {n} 张广告；没放进这次测试的广告仍是未知。",
        "coverage": "主张“{claim}”只试了一种讲法，没达标也不能说明这个主张不行。",
        "tier": {
            "direction": "按目标成本，这笔预算每个{subject}约能带来 {orders} 单，不到下结论需要的 {need} 单：这一轮只能看出方向。",
            "rough": "按目标成本，这笔预算每个{subject}约能带来 {orders} 单，不到下结论需要的 {need} 单的一半：这一轮只能看个大概。",
        },
        "placement": "Meta 自动版位（Advantage+ 版位）",
        "offer": "无优惠（原价）",
        "baseline": "没有基准：每组按业务目标（每单成本）判断。",
        "allocation": {"split": "各组平均分配预算", "single": "这一轮的预算全部给这张广告"},
        "goal": "每单成本不高于 {target} {currency}。",
        "evidence": "下结论之前，每个{subject}至少要有 {purchases} 单、{clicks} 次点击、{impressions} 次展示、{spend} {currency} 花费，并投满 {days} 天。",
        "schedule": "从开始日期起投放 {days} 天，之后等 {lag} 天归因期，第二天出结论。",
        "stop": "这一轮的预算花完或 {days} 天投满就停；出结论之前不判胜负。",
        "group": {"claims": "讲这个主张的留下的广告。", "expressions": "用这种讲法讲主张的留下的广告。",
                  "single": "要看是否达标的这张广告。"},
        "style": "Hold the visual look the kept ads were made with; nothing about the style is tested.",
    },
}

#: The claims round of a ladder test (#318), in the ideas' strategy language. Most keys are by metric:
#: ``cost_per_add_to_cart`` or ``ctr``.
LADDER_TEXT = {
    "en-US": {
        "question": {
            "cost_per_add_to_cart": "Which of these {n} claims gets adds to cart at the lowest cost?",
            "ctr": "Which of these {n} claims gets the highest link click-through rate?",
        },
        "goal": {
            "cost_per_add_to_cart": "Compare the groups' cost per add to cart; this round sets no target.",
            "ctr": "Compare the groups' link click-through rate; this round sets no target.",
        },
        "evidence": {
            "cost_per_add_to_cart": ("Before a verdict each claim needs at least {adds} adds to cart, {clicks} clicks, {impressions} "
                                     "impressions and {spend} {currency} of spend over at least {days} full days."),
            "ctr": ("Before a verdict each claim needs at least {clicks} clicks, {impressions} impressions and {spend} {currency} "
                    "of spend over at least {days} full days."),
        },
        "schedule": "Run for {days} days from the start date, then wait {lag} days for attribution; the result is read the day after.",
        "tier": {
            "direction": "At the estimated cost the budget buys about {adds} adds to cart per claim, fewer than the {need} a verdict needs: this round can show a direction only.",
            "rough": "At the estimated cost the budget buys about {adds} adds to cart per claim, under half the {need} a verdict needs: this round gives a rough read only.",
        },
        "ctr_limit": "Judged by link click-through rate because the store doesn't record adds to cart in Meta. Curious or exaggerated claims tend to get more clicks.",
        "baseline": {
            "cost_per_add_to_cart": "No baseline: each group is judged by its cost per add to cart.",
            "ctr": "No baseline: each group is judged by its link click-through rate.",
        },
        "coverage": 'The claim "{claim}" is tried with one way of telling it only; if its ads do worse, that does not show the claim itself does not work.',
        "group": "The passed ads that make this claim.",
        "style": "Hold the visual look the passed ads were made with; nothing about the style is tested.",
        "expressions": {
            "question": {
                "cost_per_add_to_cart": 'Which of these {n} ways of telling "{claim}" gets adds to cart at the lowest cost?',
                "ctr": 'Which of these {n} ways of telling "{claim}" gets the highest link click-through rate?',
            },
            "evidence": {
                "cost_per_add_to_cart": ("Before a verdict each way of telling needs at least {adds} adds to cart, {clicks} clicks, "
                                         "{impressions} impressions and {spend} {currency} of spend over at least {days} full days."),
                "ctr": ("Before a verdict each way of telling needs at least {clicks} clicks, {impressions} impressions and "
                        "{spend} {currency} of spend over at least {days} full days."),
            },
            "tier": {
                "direction": "At the estimated cost the budget buys about {adds} adds to cart per way of telling, fewer than the {need} a verdict needs: this round can show a direction only.",
                "rough": "At the estimated cost the budget buys about {adds} adds to cart per way of telling, under half the {need} a verdict needs: this round gives a rough read only.",
            },
            "ctr_limit": "Judged by link click-through rate because the store doesn't record adds to cart in Meta. Curious or exaggerated ways of telling tend to get more clicks.",
            "group": "The passed ads that tell the claim this way.",
            "one_image": 'The way of telling "{expression}" has one passed image only; a result may come from that image rather than the way of telling.',
        },
        "elements": {
            "element": {"scene": "Scene (background)", "person": "Person", "headline": "Headline"},
            "question": 'Of these {n} versions of "{expression}" that differ only in the {element}, which brings orders at a cost per order of {target} {currency} or less?',
            "original": "Original",
            "version": "{element}: {value}",
            "group": {"original": "The images of the way of telling that won, unchanged.",
                      "version": "The same ads with only the {element} changed."},
            "held": "The claim and the way of telling",
            "allowed_headline": "The headline given to Meta follows the headline on the image",
            "scope": "The result says what changing the {element} did for these ads only.",
            "baseline": "The original is the baseline; each group is also judged against the cost per order.",
        },
    },
    "zh-CN": {
        "question": {
            "cost_per_add_to_cart": "这 {n} 个主张里，哪个的每次加购成本最低？",
            "ctr": "这 {n} 个主张里，哪个的链接点击率最高？",
        },
        "goal": {
            "cost_per_add_to_cart": "比较各组的每次加购成本；这一轮不设目标。",
            "ctr": "比较各组的链接点击率；这一轮不设目标。",
        },
        "evidence": {
            "cost_per_add_to_cart": "下结论之前，每个主张至少要有 {adds} 次加购、{clicks} 次点击、{impressions} 次展示、{spend} {currency} 花费，并投满 {days} 天。",
            "ctr": "下结论之前，每个主张至少要有 {clicks} 次点击、{impressions} 次展示、{spend} {currency} 花费，并投满 {days} 天。",
        },
        "schedule": "从开始日期起投放 {days} 天，之后等 {lag} 天归因期，第二天出结论。",
        "tier": {
            "direction": "按估计的成本，这笔预算每个主张约能带来 {adds} 次加购，不到下结论需要的 {need} 次：这一轮只能看出方向。",
            "rough": "按估计的成本，这笔预算每个主张约能带来 {adds} 次加购，不到下结论需要的 {need} 次的一半：这一轮只能看个大概。",
        },
        "ctr_limit": "店铺没在 Meta 里记录加购，这一轮按链接点击率判。猎奇、夸张的说法容易被点。",
        "baseline": {
            "cost_per_add_to_cart": "没有基准：每组按每次加购成本判断。",
            "ctr": "没有基准：每组按链接点击率判断。",
        },
        "coverage": "主张“{claim}”只试了一种讲法，它的广告表现差也不能说明这个主张不行。",
        "group": "讲这个主张、通过质检的广告。",
        "style": "沿用通过质检的广告原有的画面风格；这一轮不测风格。",
        "expressions": {
            "question": {
                "cost_per_add_to_cart": "主张“{claim}”的这 {n} 种讲法里，哪种的每次加购成本最低？",
                "ctr": "主张“{claim}”的这 {n} 种讲法里，哪种的链接点击率最高？",
            },
            "evidence": {
                "cost_per_add_to_cart": "下结论之前，每种讲法至少要有 {adds} 次加购、{clicks} 次点击、{impressions} 次展示、{spend} {currency} 花费，并投满 {days} 天。",
                "ctr": "下结论之前，每种讲法至少要有 {clicks} 次点击、{impressions} 次展示、{spend} {currency} 花费，并投满 {days} 天。",
            },
            "tier": {
                "direction": "按估计的成本，这笔预算每种讲法约能带来 {adds} 次加购，不到下结论需要的 {need} 次：这一轮只能看出方向。",
                "rough": "按估计的成本，这笔预算每种讲法约能带来 {adds} 次加购，不到下结论需要的 {need} 次的一半：这一轮只能看个大概。",
            },
            "ctr_limit": "店铺没在 Meta 里记录加购，这一轮按链接点击率判。猎奇、夸张的讲法容易被点。",
            "group": "用这种讲法讲这个主张、通过质检的广告。",
            "one_image": "讲法“{expression}”只有一张通过质检的图，结果可能只是这一张图的原因，不一定是讲法的原因。",
        },
        "elements": {
            "element": {"scene": "场景（背景）", "person": "人物", "headline": "标题"},
            "question": "讲法“{expression}”只换{element}的这 {n} 个版本里，哪个能以每单不高于 {target} {currency} 的成本带来订单？",
            "original": "原样",
            "version": "{element}：{value}",
            "group": {"original": "上一轮赢的那种讲法的图，原样不动。",
                      "version": "同样的广告，只换了{element}。"},
            "held": "主张和讲法",
            "allowed_headline": "给 Meta 的标题跟着图上的标题变",
            "scope": "结论只说明换{element}对这几张广告的作用。",
            "baseline": "原样是基准；每组也按每单成本判断。",
        },
    },
}


def money(value: Decimal) -> str:
    return format(Decimal(value).quantize(CENT), "f")


def comparison_of(kept_ads) -> Comparison:
    """Claims when the kept ads make two or more claims; ways of telling when one claim is told two or more
    ways; otherwise one ad (or versions of it) checked against the goal."""
    if len({ad.angle_id for ad in kept_ads}) > 1:
        return "claims"
    if len({(ad.angle_id, ad.expression_id) for ad in kept_ads}) > 1:
        return "expressions"
    return "single"


def subjects(doc: Ideas, kept_ads, comparison: Comparison) -> list[dict]:
    """The compared objects, in the ideas' order: one per claim, per way of telling, or the one ad.

    Each names its claim (and way of telling), its combinations and its kept images, oldest kept first."""
    order = {c.id: n for n, c in enumerate(doc.combinations)}
    angles = {a.id: a for a in doc.angles}
    found = {}
    for ad in sorted(kept_ads, key=lambda ad: order.get(ad.combination_id, len(order))):
        key = ad.angle_id if comparison == "claims" else (ad.angle_id, ad.expression_id) if comparison == "expressions" else ""
        item = found.setdefault(key, {"kind": {"claims": "claim", "expressions": "expression", "single": "ad"}[comparison],
                                      "angle_id": ad.angle_id,
                                      "expression_id": None if comparison == "claims" else ad.expression_id,
                                      "combination_ids": [], "asset_version_ids": []})
        if ad.combination_id not in item["combination_ids"]:
            item["combination_ids"].append(ad.combination_id)
        item["asset_version_ids"].append(ad.asset_version_id)
    for item in found.values():
        angle = angles[item["angle_id"]]
        expression = next((e for e in angle.expressions if e.id == item["expression_id"]), None)
        item["title"] = expression.name if comparison == "expressions" and expression else angle.proposition
    return list(found.values())


def question(doc: Ideas, comparison: Comparison, items: list[dict], target: Decimal, currency: str) -> str:
    """The round's question, in the ideas' strategy language: what it compares and the goal."""
    claim = next(a.proposition for a in doc.angles if a.id == items[0]["angle_id"])
    return TEXT[doc.strategy_language]["question"][comparison].format(
        n=len(items), claim=claim[:300], target=money(target), currency=currency)


def estimate(count: int, round_budget: Decimal, target_cost: Decimal, protocol, need: int | None = None) -> dict:
    """What ``count`` compared objects sharing ``round_budget`` can show at exactly the target cost (design §5.6).

    Each gets an equal share; the orders it buys decide the tier: at least ``min_purchases`` is enough for a
    verdict, at least half of it shows a direction, less gives a rough read only. Short of enough, the money a
    verdict needs, and how many objects this budget would carry to enough (``None`` when not fewer than now, or
    not even one). ``need`` is what a verdict takes of whatever the cost is for: the protocol's orders unless a
    ladder round counts adds to cart (the result's ``expected_orders`` is then that count)."""
    need = protocol.min_purchases if need is None else need
    exact = round_budget / count / target_cost
    tier = "enough" if exact >= need else "direction" if exact * 2 >= need else "rough"
    fits = int((round_budget / (need * target_cost)).to_integral_value(rounding=ROUND_FLOOR))
    return {"budget": format((round_budget / count).quantize(CENT, rounding=ROUND_DOWN), "f"),
            "expected_orders": int(exact.to_integral_value(rounding=ROUND_FLOOR)), "tier": tier,
            "needed_budget": money(count * need * target_cost),
            "suggested_subjects": fits if tier != "enough" and 1 <= fits < count else None}


def schedule(start: date, duration_days: int, protocol) -> tuple[date, date, date]:
    """Start, last day and the day of the result (plan E9): the round matures once its attribution wait has
    passed after the last day (``today > end_date + attribution_lag_days``), so a 7-day test has its result on
    the sixteenth day counted from the start."""
    end = start + timedelta(days=duration_days - 1)
    return start, end, end + timedelta(days=protocol.attribution_lag_days + 1)


def understanding(ideas_row) -> dict:
    """The test's product understanding: the ideas' one in the plan-first shape, without the claims the AI read
    with no source (plan E1)."""
    document = {key: value for key, value in (ideas_row.understanding_json or {}).items() if key != "unsupported_claims"}
    return Understanding.model_validate(document).model_dump(mode="json")


def _group_ids(doc: Ideas, count: int) -> list[str]:
    taken = {a.id for a in doc.angles} | {e.id for a in doc.angles for e in a.expressions} | {c.id for c in doc.combinations}
    ids = []
    for n in range(1, count + 1):
        group_id = f"group_{n}"
        while group_id in taken:
            group_id = f"test_{group_id}"
        ids.append(group_id)
    return ids


def build_plan(ideas_row, kept_ads, answers, conditions: Conditions, protocol=None) -> TestPlan:
    """The whole plan of a test of ``kept_ads`` of ``ideas_row``; ``pydantic.ValidationError`` when ``TestPlan``
    refuses it. ``answers`` is a ``MarketingTestAnswers``; ``conditions`` the defaults after the user's changes."""
    from .workflow_contracts import EvaluationProtocol
    protocol = protocol or EvaluationProtocol()
    doc = Ideas.model_validate(ideas_row.ideas_json)
    text = TEXT[doc.strategy_language]
    comparison = comparison_of(kept_ads)
    items = subjects(doc, kept_ads, comparison)
    currency = conditions.currency
    subject = text["subject"][comparison]
    share = estimate(len(items), answers.round_budget, answers.target_cost, protocol)
    tail = []
    if share["tier"] != "enough":
        tail.append(text["tier"][share["tier"]].format(orders=share["expected_orders"], subject=subject,
                                                       need=protocol.min_purchases))
    target = money(answers.target_cost)
    rules = {"business_metric": "cpa", "threshold": answers.target_cost,
             "business_goal": text["goal"].format(target=target, currency=currency),
             "evidence_requirements": text["evidence"].format(
                 subject=subject, purchases=protocol.min_purchases, clicks=protocol.min_clicks,
                 impressions=protocol.min_impressions, spend=money(protocol.min_spend), currency=currency,
                 days=protocol.min_days),
             "evaluation_schedule": text["schedule"].format(days=answers.duration_days, lag=protocol.attribution_lag_days)}
    return _write_plan(ideas_row, doc, kept_ads, comparison, items, answers, conditions,
                       question(doc, comparison, items, answers.target_cost, currency), rules, tail)


def build_claims_round_plan(ideas_row, passed_ads, answers, conditions: Conditions, rules: RoundRules) -> TestPlan:
    """The plan of the first round of a ladder test (#318): one group per claim with all its passed ads, judged
    by ``rules`` (cost per add to cart, or link click-through rate when adds to cart are not recorded).
    ``answers`` is a ``MarketingLadderAnswers``; ``conditions.media_budget`` is the whole test's budget."""
    from . import ladder
    doc = Ideas.model_validate(ideas_row.ideas_json)
    return build_ladder_plan(ideas_row, passed_ads, subjects(doc, passed_ads, "claims"), "screen_angles", answers,
                             conditions, rules, unit_cost=answers.target_cost / ladder.ADDS_PER_ORDER)


def build_ladder_plan(ideas_row, ads, items: list[dict], stage: str, answers, conditions: Conditions, rules: RoundRules,
                      *, unit_cost: Decimal, element: str | None = None) -> TestPlan:
    """The plan of one round of a ladder test (#320): claims (``screen_angles``), ways of telling of one claim
    (``match_expressions``) or the versions of one way of telling that differ in ``element``
    (``optimize_elements``; ``items[0]`` is the original, the rest its versions).

    ``items`` has the shape of ``subjects``; ``unit_cost`` is the estimated cost of one add to cart (one order for
    elements), which only writes the sentence about too little money. The group name of a version comes from its
    combination's ``elements[element]``, the original's is a fixed label; the caller's titles are not used there."""
    from .workflow_contracts import MIN_ADDS_TO_CART, min_adds_to_cart
    if stage not in ("screen_angles", "match_expressions", "optimize_elements"):
        raise ValueError(f"not a ladder stage: {stage}")
    doc = Ideas.model_validate(ideas_row.ideas_json)
    language = doc.strategy_language
    base = LADDER_TEXT[language]
    currency, protocol, metric = conditions.currency, rules.protocol, rules.metric
    angle = next(a for a in doc.angles if a.id == items[0]["angle_id"])
    schedule_text = base["schedule"].format(days=answers.duration_days, lag=protocol.attribution_lag_days)
    if stage == "optimize_elements":
        return _elements_plan(ideas_row, doc, ads, items, answers, conditions, rules, unit_cost, element, angle,
                              schedule_text)
    part = base["expressions"] if stage == "match_expressions" else base
    comparison = "expressions" if stage == "match_expressions" else "claims"
    share = estimate(len(items), answers.round_budget, unit_cost, protocol, need=MIN_ADDS_TO_CART)
    tail = []
    if metric != "ctr" and share["tier"] != "enough":
        tail.append(part["tier"][share["tier"]].format(adds=share["expected_orders"], need=MIN_ADDS_TO_CART))
    if metric == "ctr":
        tail.append(part.get("ctr_limit", base["ctr_limit"]))
    threshold = f"{rules.threshold * 100:f}%" if metric == "ctr" else money(rules.threshold)
    document_rules = {"business_metric": metric, "threshold": rules.threshold,
                      "business_goal": base["goal"][metric].format(threshold=threshold, currency=currency),
                      "evidence_requirements": part["evidence"][metric].format(
                          adds=min_adds_to_cart(protocol.model_dump()), clicks=protocol.min_clicks,
                          impressions=protocol.min_impressions, spend=money(protocol.min_spend), currency=currency,
                          days=protocol.min_days),
                      "evaluation_schedule": schedule_text}
    extra = []
    if comparison == "expressions":
        extra = [part["one_image"].format(expression=item["title"][:300]) for item in items
                 if len(item["asset_version_ids"]) == 1]
    return _write_plan(ideas_row, doc, ads, comparison, items, answers, conditions,
                       part["question"][metric].format(n=len(items), claim=angle.proposition[:300]), document_rules,
                       tail, words={"baseline": base["baseline"][metric], "coverage": base["coverage"],
                                    "group": {comparison: part["group"]}, "style": base["style"]},
                       stage=stage, extra_limitations=extra)


def _elements_plan(ideas_row, doc: Ideas, ads, items, answers, conditions, rules, unit_cost, element, angle,
                   schedule_text) -> TestPlan:
    language = doc.strategy_language
    text, step_two = LADDER_TEXT[language]["elements"], TEXT[language]
    if element not in text["element"]:
        raise ValueError(f"not an element of an ad: {element}")
    if len(items) < 2:
        raise ValueError("an elements round needs the original and at least one version")
    label = text["element"][element]
    protocol, currency = rules.protocol, conditions.currency
    combos = {c.id: c for c in doc.combinations}
    named = []
    for n, item in enumerate(items):
        if n == 0:
            title = text["original"]
        else:
            value = combos[item["combination_ids"][0]].elements.get(element)
            if not value:
                raise ValueError(f"a version has no {element}")
            title = text["version"].format(element=label, value=value)
        named.append({**item, "title": title})
    subject = "version" if language == "en-US" else "版本"
    share = estimate(len(items), answers.round_budget, unit_cost, protocol)
    tail = []
    if share["tier"] != "enough":
        tail.append(step_two["tier"][share["tier"]].format(orders=share["expected_orders"], subject=subject,
                                                           need=protocol.min_purchases))
    document_rules = {"business_metric": rules.metric, "threshold": rules.threshold,
                      "business_goal": step_two["goal"].format(target=money(rules.threshold), currency=currency),
                      "evidence_requirements": step_two["evidence"].format(
                          subject=subject, purchases=protocol.min_purchases, clicks=protocol.min_clicks,
                          impressions=protocol.min_impressions, spend=money(protocol.min_spend), currency=currency,
                          days=protocol.min_days),
                      "evaluation_schedule": schedule_text}
    expression = next(e for e in angle.expressions if e.id == items[0]["expression_id"])
    question_text = text["question"].format(expression=expression.name[:300], n=len(items), element=label,
                                            target=money(rules.threshold), currency=currency)
    return _write_plan(
        ideas_row, doc, ads, "expressions", named, answers, conditions, question_text, document_rules, tail,
        words={"baseline": text["baseline"]}, stage="optimize_elements", comparison_kind="specific_factor",
        conclusion_scope="specific_factor", changed=[label],
        allowed_changes=[text["allowed_headline"]] if element == "headline" else [],
        extra_held=[text["held"]], extra_limitations=[text["scope"].format(element=label)],
        rationales=[text["group"]["original"], *[text["group"]["version"].format(element=label)] * (len(items) - 1)])


def _write_plan(ideas_row, doc: Ideas, kept_ads, comparison: Comparison, items: list[dict], answers,
                conditions: Conditions, question_text: str, rules: dict, tail: list[str],
                words: dict | None = None, stage: str | None = None, comparison_kind: str | None = None,
                conclusion_scope: str | None = None, changed: list[str] | None = None,
                allowed_changes: list[str] | None = None, extra_held: list[str] = (),
                extra_limitations: list[str] = (), rationales: list[str] | None = None) -> TestPlan:
    """What ``build_plan`` and ``build_claims_round_plan`` share: the plan's body around the round's question and
    judging ``rules`` (business metric, threshold and the three texts), and the limitations after the common ones.
    ``words`` replaces the step-2 template's own wording (baseline, coverage, group, style) where a round says it
    differently. The keyword overrides (stage, kind of comparison, scope of the conclusion, what changes, what may
    follow, extra held conditions and limitations, one rationale per group) are for the ladder's rounds; left out,
    the plan is written as in step 2."""
    text = {**TEXT[doc.strategy_language], **(words or {})}
    currency = conditions.currency
    used = {cid for item in items for cid in item["combination_ids"]}
    combos = [c for c in doc.combinations if c.id in used]
    pairs = {(c.angle_id, c.expression_id) for c in combos}
    angles = []
    for angle in doc.angles:
        expressions = [e for e in angle.expressions if (angle.id, e.id) in pairs]
        if expressions:
            angles.append({**angle.model_dump(mode="json"), "competitor_overlap": [],
                           "expressions": [e.model_dump(mode="json") for e in expressions]})
    # Comparing claims, a claim tried one way only is the plan's stated limit (#248).
    limited = [a for a in angles if len(a["expressions"]) < 2] if comparison == "claims" else []
    limitations = [text["scope"].format(n=len(kept_ads)),
                   *(text["coverage"].format(claim=a["proposition"][:300]) for a in limited), *extra_limitations, *tail]
    split = len(items) > 1
    document = {
        "stage": stage or STAGES[comparison], "question": question_text,
        "comparison_kind": comparison_kind or ("business_retest" if comparison == "single" else "whole_combinations"),
        "changed": changed or [text["changed"][comparison]],
        "allowed_changes": (allowed_changes if allowed_changes is not None
                            else [text["allowed"][comparison]] if comparison in text["allowed"] else []),
        # Visual style is held: every kept ad was made with the ideas' one style (``ideas.ideas_intent``).
        "held_constant": [*text["held"], STYLE_LABEL[doc.strategy_language], *extra_held,
                          *([text["held_split"]] if split else [])],
        "limitations": limitations, "limited_expression_coverage": bool(limited), "conclusion_scope": conclusion_scope or "combination",
        "audience": conditions.audience, "market": ideas_row.market, "ad_language": doc.ad_language,
        "strategy_language": doc.strategy_language, "language_confirmation_required": False,
        "placement": conditions.placement or text["placement"], "offer": conditions.offer or text["offer"],
        "landing_page": conditions.landing_page, "baseline": text["baseline"], "currency": currency,
        "media_budget": conditions.media_budget or answers.round_budget * conditions.max_small_rounds,
        "small_round_budget": answers.round_budget, "duration_days": answers.duration_days,
        "allocation": text["allocation"]["split" if split else "single"],
        "rules": {**rules, "stop_rule": text["stop"].format(days=answers.duration_days),
                  "max_small_rounds": conditions.max_small_rounds},
        # A test makes no image: one planned execution per combination, so no slot waits for a generation.
        "executions_per_combination": 1,
        "angles": angles, "combinations": [c.model_dump(mode="json", exclude_unset=True) for c in combos],
        "groups": [{"id": group_id, "name": item["title"][:2000], "combination_ids": item["combination_ids"],
                    "rationale": rationales[n] if rationales else text["group"][comparison]}
                   for n, (group_id, item) in enumerate(zip(_group_ids(doc, len(items)), items))],
        "plan_review": [], "guiding_questions": [], "style_variation": "held",
        # The style notes reach the image model in English, as the ideas' own do.
        "style_notes": doc.style_notes or text["style"],
        "brand_kit": doc.brand_kit.model_dump(mode="json") if doc.brand_kit else None,
    }
    return TestPlan.model_validate(document)


def check_plan(ideas_row, plan: TestPlan) -> None:
    """The checks a plan-first plan passes when it is confirmed, unchanged; ``MarketingError`` when one refuses."""
    service.validate_plan(SimpleNamespace(understanding_json=understanding(ideas_row)), plan, confirming=True,
                           allow_adds_to_cart=True)


def quote_hash(ideas_revision: int, kept_ads, answers, conditions: dict, checks: dict, protocol, plan) -> str:
    """Plan E8: what starting the test must still match -- the ideas' revision, each kept ad and the intent its
    image was made from, the answers, the conditions after the defaults, the check maximum, the protocol and the
    plan written from them."""
    return service.digest([QUOTE_VERSION, ideas_revision,
                           sorted([ad.asset_version_id, ad.intent_hash] for ad in kept_ads),
                           answers.model_dump(mode="json"), conditions, checks,
                           protocol.model_dump(mode="json"), plan])


def as_dict(conditions: Conditions) -> dict:
    return {key: str(value) if isinstance(value, Decimal) else value for key, value in asdict(conditions).items()}
