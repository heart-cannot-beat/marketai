"""What a product's Results view reads (ads-first step 3 design §5.2, #421)."""
from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import JsonValue

from .ad_tests_contracts import LadderMetric, LadderOutcome, MarketingLadderGroup, MarketingLadderStandingGroup
from .contracts import Document
from .reporting import AttributionWindow, MediaCurrency

Goal = Literal["meets_goal", "misses_goal", "not_clear"]
#: ``mock`` is example data, never real delivery; the page says so wherever it shows.
ExecutionMode = Literal["byok", "mock"]
#: ``ready``: the result can be read on the test page -- the day has come and the latest report is not evaluated.
#: ``report_missing``: the day has come and no report was sent back. ``waiting``: the day has not come.
OpenStatus = Literal["ready", "report_missing", "waiting"]


class MarketingConclusionTestOption(Document):
    """A test of the product that has a result: one round's latest evaluation is past the wait for attribution."""
    id: str
    #: The first day of its first round.
    started_on: date
    rounds: int
    execution_mode: ExecutionMode


class MarketingConclusionRound(Document):
    """One round as the Results view shows it. ``result`` and ``groups`` are the latest evaluation's, and only
    while ``status`` is ``read``: that evaluation is past the wait for attribution and, for the test's latest
    round, still reads the round's latest report. Otherwise the page sends the reader to the test page, where
    the latest round's result is read (``ready``).

    The test page reads only the latest round again, so an earlier round keeps its last result: ``outdated``
    says its reports, ad matches, days or reviews changed after that result was read. ``no_result``: the round
    is closed and has no result to show."""
    id: str
    ordinal: int
    #: What the groups differ in; a step-2 test of one ad compares nothing (``single``).
    compares: Literal["claims", "expressions", "elements", "single"]
    metric: LadderMetric
    attribution_window: AttributionWindow
    #: The first and last day the evaluation covers, after a moved start or an early end.
    start_date: date
    end_date: date
    result_date: date
    status: Literal["read", "ready", "report_missing", "waiting", "no_result"]
    outdated: bool = False
    result: Literal["winner", "no_conclusion", "passed", "none_passed"] | None = None
    why_not_separated: Literal["short_of_data", "unsteady_daily_numbers", "uneven_spend", "observational",
                               "overlapping"] | None = None
    groups: list[MarketingLadderGroup]


class MarketingConclusionSummary(Document):
    """What the whole test has found so far, from the rounds that are ``read``.

    ``passed_by_orders``: ``groups`` met the cost per order, cheapest first. ``leading``: no group did, and
    ``groups`` won the latest round judged by adds to cart or click rate (``metric``); orders have not confirmed
    them. A step-2 test, every round of which is judged by orders, otherwise says ``not_clear`` -- ``remaining``
    is how many orders the closest group still needs, None when something else holds it back -- or
    ``none_passed``. ``none``: nothing of the above."""
    kind: Literal["passed_by_orders", "leading", "not_clear", "none_passed", "none"]
    metric: LadderMetric | None = None
    groups: list[MarketingLadderStandingGroup]
    remaining: int | None = None


class MarketingConclusionOpenRound(Document):
    """The round whose result is still to come or to be read."""
    ordinal: int
    result_date: date
    status: OpenStatus


class MarketingConclusionWaiting(MarketingConclusionOpenRound):
    """The product's test in progress while no test of it has a result."""
    test_id: str
    #: False while the test's checks still run: it opens on the "take to test" screen.
    package_made: bool


class MarketingConclusionHandoff(Document):
    """Where a group stands with Localization (design §5.4, §5.7): each group that met the cost per order, and
    each group that has a handoff written -- one that no longer stands is said even after its group stopped
    passing. The states are ``app.marketing.evidence_handoff.group_standings``'s; ``reason`` is a refusal code
    with ``params`` for its sentence. Confirming happens on the test page."""
    round_id: str
    ordinal: int
    group_id: str
    label: str
    state: Literal["can_hand_off", "handed_off", "needs_reconfirm", "cannot"]
    handed: int
    available: int
    reason: str | None = None
    params: dict[str, JsonValue] | None = None
    #: A handoff of the group that stands, for the link into Localization.
    decision_id: str | None = None


class MarketingConclusionTest(Document):
    """The chosen test: a sentence's worth of what it found, its rounds newest first, and what can follow."""
    id: str
    #: A ladder test goes claims, ways of telling, elements; a step-2 test judges every round by orders.
    ladder: bool
    execution_mode: ExecutionMode
    currency: MediaCurrency
    #: The cost per order the user gave.
    target_cost: str
    ended: bool
    summary: MarketingConclusionSummary
    #: The latest round while its result is still to come or to be read.
    open_round: MarketingConclusionOpenRound | None = None
    rounds: list[MarketingConclusionRound]
    handoffs: list[MarketingConclusionHandoff]


class MarketingConclusionFinding(Document):
    """One claim or way of telling a round compared, as that round's latest evaluation left it. An orders round
    reads ``goal``; the others ``outcome``."""
    kind: Literal["claim", "expression"]
    label: str
    metric: LadderMetric
    outcome: LadderOutcome
    goal: Goal | None = None
    test_id: str
    started_on: date
    round_id: str
    ordinal: int
    execution_mode: ExecutionMode


class MarketingProductConclusion(Document):
    """``get_marketing_product_conclusion``: what the product's tests have found so far.

    Only test projects count; tests made the earlier way never appear. ``empty`` says why there is no test to
    show: the product has none (``no_tests``), one is in progress and no round has a result yet (``waiting``,
    with ``waiting``), or all ended without one (``none_reported``). Every number is a round's latest
    evaluation's; reading evaluates nothing and writes nothing."""
    product_id: str
    empty: Literal["no_tests", "waiting", "none_reported"] | None = None
    waiting: MarketingConclusionWaiting | None = None
    #: The tests that have a result, newest first.
    tests: list[MarketingConclusionTestOption]
    #: The one asked for, else the newest of ``tests``.
    test: MarketingConclusionTest | None = None
    #: Across every test of the product, newest first.
    findings: list[MarketingConclusionFinding]
