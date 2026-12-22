"""Response shapes of the test-project endpoints (ADR 0019, #247).

New data goes out on new endpoints: the plan-first and ideas responses keep their exact fields, because the
web's generated validators reject unknown keys.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import Field, field_validator, model_validator
from pydantic_core import PydanticCustomError

from .contracts import Document, Text
from .ad_test_progress_contracts import MarketingTestChangedAd
from .ideas_contracts import AdReason
from .reporting import AttributionWindow, MediaCurrency


class MarketingTestPlanSummary(Document):
    """The parts of the test's plan the user chose or can see at a glance; money in the plan's currency."""
    #: Cost per order at or under which an ad meets the goal (the plan's CPA threshold).
    target_cost: str
    round_budget: str
    duration_days: int
    currency: MediaCurrency
    landing_page: str


class MarketingTestRoundSummary(Document):
    id: str
    ordinal: int
    state: Literal["reviewing", "handoff", "awaiting_data", "evaluated", "closed"]
    #: The frozen dates; the round's snapshot never changes.
    start_date: date
    end_date: date
    #: The dates the evaluation uses: the frozen ones plus any later move of the start or early end (#253).
    effective_start_date: date
    effective_end_date: date


class MarketingTestDetail(Document):
    id: str
    revision: int
    product_id: str
    #: The ads-first ideas whose kept ads this test took.
    source_project_id: str
    #: Claims against each other, one claim's ways of telling it, or one ad against the goal.
    comparison: Literal["claims", "expressions", "single"]
    plan_summary: MarketingTestPlanSummary
    rounds: list[MarketingTestRoundSummary]
    #: The round not yet closed, if any: while it is set, the product has this test in progress.
    current_round_id: str | None
    created_at: str


class MoveMarketingTestStart(Document):
    """The day the ads actually went live; the round's end moves with it (#253)."""
    start_date: date
    reason: str | None = Field(default=None, max_length=500)


class EndMarketingTestRoundEarly(Document):
    """The last day the ads ran; the evaluation takes it as the round's last day (#253)."""
    end_date: date
    reason: str | None = Field(default=None, max_length=500)


class MarketingTestScheduleChange(Document):
    id: str
    kind: Literal["start_moved", "ended_early"]
    #: ``start_moved``: the new first day; ``ended_early``: the last day the ads ran.
    date: date
    reason: str | None
    #: Who made the change.
    actor_id: str
    created_at: str


class MarketingTestRoundSchedule(Document):
    """This round's schedule (#253): the frozen dates never change; the effective ones are what is evaluated."""
    test_id: str
    round_id: str
    #: The round's revision, for ``If-Match`` on the next change.
    revision: int
    start_date: date
    end_date: date
    effective_start_date: date
    effective_end_date: date
    ended_early: bool
    #: The first day the result can be read: the day after the last day plus the attribution lag.
    result_date: date
    #: Whether the start can still move: the round is open, not ended early and has no confirmed report.
    start_movable: bool
    #: Every change, oldest first; the latest of each kind is in effect.
    changes: list[MarketingTestScheduleChange]


class MarketingTestComparisonResult(Document):
    """One compared group of ads (a claim, a way of telling it, or the one ad) in the round's latest evaluation."""
    id: str
    label: str
    #: Met the cost-per-order goal, missed it, or cannot tell yet.
    status: Literal["meets_goal", "misses_goal", "not_clear"]
    purchases: str
    #: Orders still missing to reach the protocol's minimum; zero once reached.
    remaining_purchases: int
    #: The ads the conclusion covers.
    asset_version_ids: list[str]


class MarketingTestResult(Document):
    """The minimal result of a round (design §5.9): its schedule and, once evaluated, each group's status."""
    test_id: str
    round_id: str
    schedule: MarketingTestRoundSchedule
    #: Whether today is on or after ``schedule.result_date``.
    mature: bool
    min_purchases: int
    #: A conclusion covers these ads, not the claim or the way of telling it in general.
    scope: Literal["these_ads"]
    #: The latest evaluation, if any; ``current`` is false once data, dates or reviews changed since.
    evaluation_id: str | None
    evaluated_at: str | None
    current: bool
    comparisons: list[MarketingTestComparisonResult]


def _known_timezone(value):
    if value is not None:
        try:
            ZoneInfo(value)
        except (KeyError, ValueError) as exc:
            raise PydanticCustomError("marketing_timezone_invalid", "无效的广告账户时区") from exc
    return value


class MarketingTestAnswers(Document):
    """What taking kept ads to a test asks (design §5.2): three answers, the landing page when the product has
    no link, and any default the user changed. Read from the quote's query; the start command (#249) sends the
    same answers with the quote hash it confirms."""
    #: Cost per order at or under which an ad meets the goal: the plan's CPA threshold.
    target_cost: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    #: This round's budget, split evenly across the compared objects.
    round_budget: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    #: At least the protocol's ``min_days`` (7).
    duration_days: int = Field(ge=7, le=90)
    #: Where the ads send people; the product link when omitted. Required when the product has none.
    landing_page: str | None = Field(default=None, max_length=2000, pattern=r"^https?://\S+$")
    # The defaults (design §5.2), each changeable; omitted keeps the default.
    audience: Text | None = None
    offer: Text | None = None
    placement: Text | None = None
    currency: MediaCurrency | None = None
    #: The ad account's time zone (the browser's); UTC when omitted.
    account_timezone: str | None = Field(default=None, max_length=64)
    #: Tomorrow in the ad account's time zone when omitted.
    start_date: date | None = None
    attribution_window: AttributionWindow | None = None
    #: The whole test's limits: at most this many rounds (3) and this budget (three times this round's).
    max_small_rounds: int | None = Field(default=None, ge=1, le=20)
    media_budget: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)

    @field_validator("account_timezone")
    @classmethod
    def known_timezone(cls, value):
        return _known_timezone(value)


class StartMarketingTest(Document):
    """The start command (#249): what the user saw on the quote -- the answers it was read with, its hash and the
    kept ads -- confirmed with one click. Anything that changed since refuses the start (``test_quote_changed``)."""
    answers: MarketingTestAnswers
    quote_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    #: The kept ads the page showed, in any order.
    asset_version_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(max_length=200)


class MarketingTestSubject(Document):
    """One compared object: a claim, one way of telling a claim, or the one ad."""
    kind: Literal["claim", "expression", "ad"]
    angle_id: str
    expression_id: str | None
    #: The claim, or the way of telling it, in the ideas' strategy language.
    title: str
    combination_ids: list[str]
    asset_version_ids: list[str]
    #: Its equal share of this round's budget.
    budget: str
    #: Orders that share buys at exactly the target cost, rounded down.
    expected_orders: int


class MarketingTestChecks(Document):
    """The "look together" check the start command admits (plan E6): one call per kept ad, paid in BYOK."""
    available: bool
    unavailable_reason: str | None
    quantity: int
    #: The most it can cost: the start button's "at most".
    maximum_cost: str
    currency: Literal["USD"] = "USD"


class MarketingTestRefusedAd(Document):
    asset_version_id: str
    status: Literal["draft", "needs_redo"]
    reasons: list[AdReason]


class MarketingTestQuote(Document):
    """Whether the money answers the round's question, when the result is due and what starting costs at most.

    Read-only; the page shows these numbers and does not compute its own (design §5.6). ``available`` false
    names why (``unavailable_reason``); a plan the confirming checks refuse names their code (``plan_error``)."""
    available: bool
    unavailable_reason: Literal["ideas_not_ready", "no_kept_ads", "ads_not_exportable", "ads_execution_mixed",
                                "start_date_past", "landing_page_required", "plan_invalid", "checks_unavailable"] | None
    plan_error: str | None
    #: The kept ads that may not be exported yet, with why: check them before download first.
    not_exportable: list[MarketingTestRefusedAd]
    ideas_revision: int
    execution_mode: Literal["byok", "mock"] | None
    comparison: Literal["claims", "expressions", "single"] | None
    #: The round's question, in the ideas' strategy language.
    question: str | None
    subjects: list[MarketingTestSubject]
    target_cost: str
    round_budget: str
    currency: MediaCurrency
    duration_days: int
    #: Orders each compared object needs for a verdict (the protocol's ``min_purchases``).
    min_purchases: int
    #: Enough for a verdict, a direction only, or a rough read only.
    tier: Literal["enough", "direction", "rough"] | None
    #: What a verdict on every compared object needs: objects x ``min_purchases`` x target cost.
    needed_budget: str | None
    #: Short of enough: compare this many and each would get enough.
    suggested_subjects: int | None
    start_date: date
    end_date: date
    #: The day the result is due: the last day plus the attribution wait, plus one.
    conclusion_date: date
    account_timezone: str
    attribution_window: AttributionWindow
    attribution_lag_days: int
    landing_page: str | None
    landing_page_source: Literal["product_link", "answer"] | None
    checks: MarketingTestChecks
    quote_hash: str


class MarketingLadderAnswers(Document):
    """What taking passed ads to a ladder test asks (#318): the answers of ``MarketingTestAnswers`` less the
    attribution window, which each round fixes itself (ADR 0020), plus whether the store records adds to cart.
    Read from the quote's query; the start command sends the same answers with the quote hash it confirms."""
    #: The cost per order the third round judges by; the first two rounds use it to estimate the money.
    target_cost: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    #: The first round's budget, split evenly across the claims.
    round_budget: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    #: At least the protocol's ``min_days`` (7).
    duration_days: int = Field(ge=7, le=90)
    #: Whether Meta records adds to cart for the store. It decides whether the first two rounds are judged by
    #: cost per add to cart or by link click-through rate, and cannot be changed once the test has started.
    adds_to_cart_tracked: bool
    #: Where the ads send people; the product link when omitted. Required when the product has none.
    landing_page: str | None = Field(default=None, max_length=2000, pattern=r"^https?://\S+$")
    audience: Text | None = None
    offer: Text | None = None
    placement: Text | None = None
    currency: MediaCurrency | None = None
    #: The ad account's time zone (the browser's); UTC when omitted.
    account_timezone: str | None = Field(default=None, max_length=64)
    #: Tomorrow in the ad account's time zone when omitted.
    start_date: date | None = None
    #: The whole test's limits: at most this many rounds (3) and this budget (the three rounds' estimate).
    max_small_rounds: int | None = Field(default=None, ge=1, le=20)
    media_budget: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)

    @field_validator("account_timezone")
    @classmethod
    def known_timezone(cls, value):
        return _known_timezone(value)


class StartMarketingLadder(Document):
    """The ladder start command: what the user saw on the quote -- the answers, its hash and the passed ads."""
    answers: MarketingLadderAnswers
    quote_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    #: The passed ads the page showed, in any order.
    asset_version_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(max_length=200)


class MarketingLadderSubject(Document):
    """One claim of the first round, with all its passed ads."""
    angle_id: str
    #: The claim, in the ideas' strategy language.
    title: str
    combination_ids: list[str]
    asset_version_ids: list[str]
    #: Its equal share of the first round's budget.
    budget: str
    #: Adds to cart that share buys at the estimated cost, rounded down.
    expected_adds_to_cart: int


class MarketingLadderRoundEstimate(Document):
    """What one of the three rounds is estimated to cost and when its result is due."""
    ordinal: int
    compares: Literal["claims", "expressions", "elements"]
    groups: int
    metric: Literal["cost_per_add_to_cart", "ctr", "cpa"]
    attribution_window: AttributionWindow
    budget: str
    days_to_result: int


class MarketingLadderQuote(Document):
    """The claims round of a ladder test before it starts: what it compares, whether the money is enough, what
    the three rounds are estimated to cost and what starting costs at most. Read-only (``available`` false names
    why in ``unavailable_reason``; a plan the confirming checks refuse names their code in ``plan_error``)."""
    available: bool
    unavailable_reason: Literal["ideas_not_ready", "no_passed_ads", "passed_claims_too_few", "ads_not_exportable",
                                "passed_ads_execution_mixed", "start_date_past", "landing_page_required",
                                "plan_invalid", "checks_unavailable"] | None
    plan_error: str | None
    #: The passed ads that may not be exported yet, with why.
    not_exportable: list[MarketingTestRefusedAd]
    ideas_revision: int
    execution_mode: Literal["byok", "mock"] | None
    #: The round's question, in the ideas' strategy language.
    question: str | None
    #: The plan's limits, as written in the plan.
    limitations: list[str]
    subjects: list[MarketingLadderSubject]
    target_cost: str
    round_budget: str
    currency: MediaCurrency
    duration_days: int
    adds_to_cart_tracked: bool
    #: What the first round judges by: cost per add to cart, or link click-through rate when not recorded.
    metric: Literal["cost_per_add_to_cart", "ctr"]
    #: Adds to cart each claim needs for a verdict; ``None`` when judged by click-through rate.
    min_adds_to_cart: int | None
    #: Target cost divided by the adds to cart an order costs.
    estimated_cost_per_add_to_cart: str
    #: Enough for a verdict, a direction only, or a rough read only.
    tier: Literal["enough", "direction", "rough"] | None
    needed_budget: str | None
    suggested_subjects: int | None
    #: The three rounds' estimate.
    rounds: list[MarketingLadderRoundEstimate]
    #: The whole test's budget cap in effect, and the default (the three rounds' estimate) it started from.
    media_budget: str
    default_media_budget: str
    max_small_rounds: int
    start_date: date
    end_date: date
    #: The day the first round's result is due: the last day plus the attribution wait, plus one.
    conclusion_date: date
    account_timezone: str
    attribution_window: AttributionWindow
    attribution_lag_days: int
    landing_page: str | None
    landing_page_source: Literal["product_link", "answer"] | None
    checks: MarketingTestChecks
    quote_hash: str


class MarketingTestReportUpload(Document):
    """One confirmed report of a round: a first upload, or a correction that replaces an earlier one (#255)."""
    batch_id: str
    #: A correction replaces the days of the upload it names; an upload adds its own.
    kind: Literal["upload", "correction"]
    replaces_batch_id: str | None
    #: When the report was uploaded: its batch's ``created_at``.
    uploaded_at: str
    #: Who uploaded it: the person on the first audit event naming the batch; ``None`` when that event names nobody.
    uploaded_by: str | None
    row_count: int


class MarketingTestHistoryRound(MarketingTestRoundSummary):
    #: The round's confirmed reports, oldest first; a previewed upload that was never confirmed is not one.
    reports: list[MarketingTestReportUpload]


class MarketingTestHistoryItem(Document):
    """A test of the product, as ``MarketingTestDetail`` shows it, with each round's reports."""
    id: str
    source_project_id: str
    comparison: Literal["claims", "expressions", "single"]
    plan_summary: MarketingTestPlanSummary
    rounds: list[MarketingTestHistoryRound]
    current_round_id: str | None
    created_at: str


class MarketingEarlierTest(Document):
    """A test made the earlier way (plan first) that stands for the product, with each round's reports."""
    id: str
    state: Literal["input", "understanding_draft", "understanding_confirmed", "plan_draft", "plan_confirmed"]
    #: The product name of its understanding, or the start of its source text, as the earlier test list shows it.
    product_name: str
    rounds: list[MarketingTestHistoryRound]
    created_at: str


class MarketingTestHistory(Document):
    """``list_marketing_tests``: a product's tests and its earlier tests, each newest first (design §5.10)."""
    product_id: str
    tests: list[MarketingTestHistoryItem]
    #: Plan-first tests started from this product's card (``app.marketing.card_lineage``), or from pasted text
    #: whose confirmed understanding is this product.
    earlier_tests: list[MarketingEarlierTest]


class AcceptedTestFindings(Document):
    """Findings of one kept ad's "look together" check the user accepts as they are ("this is fine"), and why."""
    asset_version_id: str = Field(min_length=1, max_length=64)
    #: The round's check the user looked at (``paired_ai_qc.id`` of the round's asset). A newer check has to be
    #: looked at again.
    check_id: str = Field(min_length=1, max_length=64)
    #: The ``check_id`` of each accepted finding of that check.
    finding_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(min_length=1, max_length=20)
    #: Why the ad may go as it is; kept on the round's review record of the ad.
    note: str = Field(min_length=1, max_length=500)


class CompleteMarketingTestStart(Document):
    """After the checks (#250): record the round's review of each kept ad and make its ad package. The page sends
    it once every check has its result, with the findings the user accepted; it is safe to send again."""
    accepted_findings: list[AcceptedTestFindings] = Field(default_factory=list, max_length=60)
    #: The round the page shows. A ladder test's next round starts at the same revision as the one before, so a
    #: page still on an earlier round is told apart by this (``stale_round_revision``); left out, the test's
    #: current round.
    round_id: str | None = Field(default=None, min_length=1, max_length=64)


class MarketingTestCheckEvidence(Document):
    """What one passed check stands on (plan E5): a finding of the ad's own check (``ideas_check``) or of the round's
    "look together" check (``paired_check``) that passed or that the user accepted, or what a check before download
    (``verification``) recorded -- an accepted finding, a checked fact or photo, the look of an ad made without a
    photo. ``id`` is the check's or the record's."""
    source: Literal["ideas_check", "paired_check", "verification"]
    id: str
    finding_id: str | None = None
    fact_id: str | None = None
    photo_id: str | None = None
    #: The ad whose product the user confirmed looks right (it was made without a product photo).
    asset_version_id: str | None = None


class MarketingTestAcceptedFinding(Document):
    """A finding of the "look together" check the user accepted as it is, with the reason they gave."""
    #: The round's check the finding is in.
    check_id: str
    finding_id: str
    status: Literal["fail", "unknown"]
    note: str


class MarketingTestAdReview(Document):
    """The round's review record of one kept ad: every check it was asked, passed, each with its evidence."""
    asset_version_id: str
    review_id: str
    checks: dict[str, Literal["pass"]]
    evidence: dict[str, list[MarketingTestCheckEvidence]]
    accepted_findings: list[MarketingTestAcceptedFinding]
    #: Who completed the start.
    actor_id: str
    created_at: str


class MarketingTestPackage(Document):
    """``complete_marketing_test_start``: the round's ad package and the review of each ad in it.

    The Worker builds the ZIP (``handoff_state`` queued, running, ready or failed); the round's own handoff paths
    download it or try again."""
    test_id: str
    round_id: str
    handoff_id: str
    handoff_state: Literal["queued", "running", "ready", "failed"]
    reviews: list[MarketingTestAdReview]


class CancelMarketingTest(Document):
    """Cancel a test before its ad package is made: its round ends as stopped by the user, kept as it is."""
    #: Why, e.g. an ad to swap or leave out; the round's close note (a short default without one).
    note: Text | None = None
    #: The round the page shows; a page still on an earlier round of a ladder test is refused
    #: (``stale_round_revision``). Left out, the test's current round.
    round_id: str | None = Field(default=None, min_length=1, max_length=64)


LadderOutcome = Literal["won", "lost", "retry_later", "not_yet"]
LadderStep = Literal["expressions", "elements", "rerun_top_two", "new_claims", "end"]
LadderMetric = Literal["cost_per_add_to_cart", "ctr", "cpa"]


class MarketingLadderAdNumbers(Document):
    """One ad's numbers in a group, for reference only: they take no part in the group's outcome."""
    asset_version_id: str
    spend: str
    adds_to_cart: str | None = None
    purchases: str | None = None
    estimate: str | None = None


class MarketingLadderGroup(Document):
    """A compared group in a round's latest evaluation. ``adds_to_cart`` is set on adds-to-cart rounds,
    ``purchases`` and ``goal`` on orders rounds.

    ``outcome`` is the round's verdict for the group on add and CTR rounds; on order rounds it only says whether the
    group separated from the others, so read ``goal`` for whether it met the cost per order (the two can differ,
    e.g. ``retry_later`` with ``meets_goal``).

    ``remaining`` is how many more adds (add rounds) or orders (order rounds) the group needs; None on CTR rounds.
    A ``not_yet`` group can have ``remaining`` 0 when the evaluation held it back for a data problem (e.g. missing
    day rows, changed delivery conditions): ``reason_codes`` then says why."""
    id: str
    label: str
    combination_ids: list[str]
    outcome: LadderOutcome
    goal: Literal["meets_goal", "misses_goal", "not_clear"] | None = None
    spend: str
    adds_to_cart: str | None = None
    purchases: str | None = None
    estimate: str | None = None
    interval_low: str | None = None
    interval_high: str | None = None
    remaining: int | None = None
    reason_codes: list[str]
    ads: list[MarketingLadderAdNumbers]


class MarketingLadderQcChange(Document):
    """An ad of the round that the ideas' quality check rejected after the round started."""
    asset_version_id: str
    reasons: list[str]
    recorded_at: str


class MarketingLadderRound(Document):
    """One round of a ladder test as read now: its latest evaluation's outcome, or none until it is mature."""
    id: str
    ordinal: int
    state: Literal["reviewing", "handoff", "awaiting_data", "evaluated", "closed"]
    compares: Literal["claims", "expressions", "elements"]
    metric: LadderMetric
    attribution_window: AttributionWindow
    start_date: date
    end_date: date
    effective_start_date: date
    effective_end_date: date
    result_date: date
    evaluation_id: str | None = None
    evaluated_at: str | None = None
    #: Whether the evaluation still reads the round's latest report; a stale one only shows, it cannot be built on.
    current: bool
    result: Literal["winner", "no_conclusion", "passed", "none_passed"] | None = None
    relative_status: Literal["not_compared", "insufficient", "no_clear_difference",
                             "separated_under_observed_conditions"] | None = None
    why_not_separated: Literal["short_of_data", "unsteady_daily_numbers", "uneven_spend", "observational",
                               "overlapping"] | None = None
    limitations: list[str]
    groups: list[MarketingLadderGroup]
    top_two: list[str]
    qc_changed_after_start: list[MarketingLadderQcChange]
    changed_ads: list[MarketingTestChangedAd]


class MarketingLadderCap(Document):
    """The test's money and rounds: what it may spend and use, what it has and what is left."""
    media_budget: str
    max_small_rounds: int
    spent: str
    remaining_budget: str
    rounds_used: int
    remaining_rounds: int


class RaiseMarketingTestCap(Document):
    """Raising a ladder test's cap (#320): the new total media budget and maximum number of rounds. Neither may be
    lower than now, and at least one is higher."""
    media_budget: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    max_small_rounds: int = Field(ge=1, le=20)
    note: str = Field(default="", max_length=1000)


class EndMarketingLadder(Document):
    """Stopping a ladder test here (#320): the latest round closes and the test ends. ``note`` is what the closed
    round says; left empty, it says "Stopped here." in the round's plan language."""
    note: str = Field(default="", max_length=1000)


class MarketingLadderStandingGroup(MarketingLadderGroup):
    round_id: str
    ordinal: int


class MarketingLadderStanding(Document):
    """What the whole test has found so far: groups that passed by orders, else the latest winner's groups."""
    kind: Literal["passed_by_orders", "leading", "none"]
    metric: LadderMetric | None = None
    groups: list[MarketingLadderStandingGroup]


class MarketingLadder(Document):
    """``get_marketing_ladder``: every round's outcome, what may follow, the cap and what the test has found.
    ``execution_mode`` ``mock`` rounds are example data; the page says so."""
    test_id: str
    revision: int
    product_id: str
    source_project_id: str
    execution_mode: Literal["byok", "mock"]
    adds_to_cart_tracked: bool
    target_cost: str
    currency: MediaCurrency
    rounds: list[MarketingLadderRound]
    current_round_id: str
    ended: bool
    next_steps: list[LadderStep]
    recommended_step: LadderStep | None = None
    cap: MarketingLadderCap
    standing: MarketingLadderStanding


LadderRoundKind = Literal["expressions", "elements", "rerun_top_two", "new_claims"]
LadderElement = Literal["scene", "person", "headline"]


class MarketingLadderRoundAnswers(Document):
    """What the next round of a ladder test asks (#320): which step, this round's budget, its days and start, and
    for an elements round the one element that changes. Everything else -- audience, landing page, offer,
    placements, currency, the ad account's time zone -- stays the first round's, and the cost per order is the
    ladder's own. Read from the quote's query; starting the round sends the same answers with the quote hash."""
    kind: LadderRoundKind
    #: This round's budget, split evenly across its groups.
    round_budget: Decimal = Field(gt=0, max_digits=14, decimal_places=2, allow_inf_nan=False)
    #: At least the protocol's ``min_days`` (7).
    duration_days: int = Field(ge=7, le=90)
    #: Tomorrow in the ad account's time zone when omitted.
    start_date: date | None = None
    #: The element an elements round changes: required for ``elements``, refused for any other kind.
    element: LadderElement | None = None
    #: Claims an earlier claims round of this test had -- one that lost, say -- added back to new claims (design
    #: §5.5): each still in the ideas with passed ads, else ``ladder_claim_not_retestable``. Only for
    #: ``new_claims``; a repeated query parameter on the quote.
    claim_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def element_only_for_elements(self):
        if (self.kind == "elements") != (self.element is not None):
            raise PydanticCustomError("ladder_element_invalid", "比元素要选换哪种元素；别的下一轮不选元素。")
        return self

    @model_validator(mode="after")
    def claims_only_for_new_claims(self):
        if self.claim_ids and self.kind != "new_claims":
            raise PydanticCustomError("ladder_claim_ids_invalid", "只有换新主张重测时才能加回主张。")
        return self


class StartMarketingLadderRound(Document):
    """Starting the next round of a ladder test: what the user saw on its quote -- the answers, its hash and the
    round's ads."""
    answers: MarketingLadderRoundAnswers
    quote_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    #: The ads of the quote's groups, in any order.
    asset_version_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(max_length=200)


class MarketingLadderRoundSubject(Document):
    """One group of the next round: a claim, a way of telling it, the original or one version of an element."""
    #: The claim, the way of telling, the group's name in the rerun round, or the original / the version's element.
    title: str
    angle_id: str
    expression_id: str | None
    combination_ids: list[str]
    asset_version_ids: list[str]
    #: Its equal share of this round's budget.
    budget: str
    #: What that share buys at the estimated cost, rounded down: adds to cart (also on a click-through round),
    #: or orders on an elements round.
    expected: int


class MarketingLadderRoundQuote(Document):
    """The next round of a ladder test before it starts (#320): what it compares, whether the money is enough
    and what starting costs at most. Read-only. ``available`` false names the first reason in
    ``unavailable_reason`` (a refused plan's code in ``plan_error``); ``subjects`` still lists the groups whenever
    they can be made, and ``not_exportable`` and ``not_passed`` name each ad in the way."""
    available: bool
    unavailable_reason: Literal[
        "ladder_ended", "round_not_evaluated", "step_not_available", "ideas_not_ready", "no_new_claims",
        "ads_not_passed", "ads_not_exportable", "ladder_groups_too_few", "passed_ads_execution_mixed",
        "start_date_past", "ladder_rounds_used_up", "ladder_budget_short", "plan_invalid", "checks_unavailable"] | None
    plan_error: str | None
    #: The round's ads that may not be exported yet, with why: check them before download first.
    not_exportable: list[MarketingTestRefusedAd]
    #: The images a rerun or an elements round's original carries over that are no longer passed.
    not_passed: list[str]
    #: The test's revision, for ``If-Match`` when the round starts.
    test_revision: int
    #: None when the ideas the test came from are gone.
    ideas_revision: int | None
    #: The number this round would have.
    ordinal: int
    kind: LadderRoundKind
    element: LadderElement | None
    compares: Literal["claims", "expressions", "elements"]
    metric: LadderMetric
    attribution_window: AttributionWindow
    attribution_lag_days: int
    #: The latest round's: example data (``mock``) or real.
    execution_mode: Literal["byok", "mock"]
    #: The round's question and the plan's limits, as the plan writes them; None and empty while no plan is written.
    question: str | None
    limitations: list[str]
    subjects: list[MarketingLadderRoundSubject]
    #: The ladder's cost per order.
    target_cost: str
    round_budget: str
    currency: MediaCurrency
    duration_days: int
    #: Adds to cart each group needs for a verdict, on a round judged by cost per add to cart.
    min_adds_to_cart: int | None
    #: Orders each group needs for a verdict, on an elements round.
    min_purchases: int | None
    #: The cost of one add to cart (one order on an elements round) the money is estimated at: the latest round's
    #: (its winner's on a ways-of-telling round, all its groups' otherwise), else the cost per order's.
    estimated_cost: str
    estimate_source: Literal["last_round", "target"]
    tier: Literal["enough", "direction", "rough"] | None
    needed_budget: str | None
    suggested_subjects: int | None
    #: The test's cap before this round: what is left is what the round's budget must fit in.
    cap: MarketingLadderCap
    start_date: date
    end_date: date
    #: The day the round's result is due: the last day plus the attribution wait, plus one.
    conclusion_date: date
    #: The first round's.
    account_timezone: str
    checks: MarketingTestChecks
    quote_hash: str


class MarketingClaimRound(Document):
    """A claims round of a ladder test that included the claim; ``outcome`` is None until the round has a result."""
    test_id: str
    round_id: str
    ordinal: int
    outcome: LadderOutcome | None = None


class MarketingClaimResult(Document):
    angle_id: str
    rounds: list[MarketingClaimRound]


class MarketingClaimResults(Document):
    """``list_marketing_claim_results``: the claims rounds each claim of these ideas reached, newest first."""
    project_id: str
    claims: list[MarketingClaimResult]


class MarketingLadderGenerationAnswers(Document):
    """What the pictures of the next round ask (#317, #321), from the quote's query: which step -- the ways of telling
    of the claim that won (``expressions``), or the versions of the way of telling that won (``elements``, which
    needs the ``element`` that changes and refuses it for any other kind) -- and how many new ways of telling or
    versions to add (0 only fills the ones it has with their pictures)."""
    kind: Literal["expressions", "elements"]
    count: int = Field(default=2, ge=0, le=3)
    element: LadderElement | None = None

    @model_validator(mode="after")
    def element_only_for_elements(self):
        if (self.kind == "elements") != (self.element is not None):
            raise PydanticCustomError("ladder_element_invalid", "比元素要选换哪种元素；别的下一轮不选元素。")
        return self


class MarketingLadderGenerationStep(Document):
    """One kind of separate paid call the page makes, with the most each may cost and all of them together."""
    step: Literal["ways_of_telling", "element_versions", "images", "checks"]
    quantity: int
    unit_maximum: str
    maximum_cost: str


class MarketingLadderWayImages(Document):
    """A way of telling of the claim, the combination that makes its pictures and how many it has and lacks."""
    expression_id: str
    combination_id: str
    #: Its pictures that count: of this execution mode, not needing redo, not rejected, and those on the way.
    images: int
    missing: int
    #: The way of telling has a combination in the latest round's frozen plan; false for one added since.
    in_latest_round: bool


class MarketingLadderElementVersionImages(Document):
    """A version of the original ad (#321) -- the way of telling that won, with one element changed -- how many
    pictures it has and which of the original's pictures it lacks one made from."""
    combination_id: str
    #: What the version changes the element to (its ``elements[element]``).
    value: str
    #: Its pictures that count (of this execution mode, not needing redo, not rejected) and those on the way.
    images: int
    missing: int
    #: The original's pictures (``base_asset_version_ids``) it has no counted picture or one on the way made from.
    missing_from: list[str]


class MarketingLadderGenerationQuote(Document):
    """The most the pictures before the ways of telling or the elements are compared may cost (#317, #321): one
    drafting call for the new ways of telling or versions, their pictures, the missing ones of those it has, and
    every picture's check. Each is a separate paid call the page makes under its own quote; this is only the number
    on the button, with no hash. Read-only: ``unavailable_reason`` is the first reason (a ``SelectionError`` code
    for the money) and the steps are empty until the claim's ways of telling (or the original's pictures) are known.

    For ``elements`` the claim and way of telling are the ones that won the latest ways-of-telling round,
    ``base_asset_version_ids`` the original's pictures that round was frozen with (still in the ideas; each version
    gets one picture from each, so ``images_each`` is their number) and ``versions`` the versions with their
    pictures; for ``expressions`` those four are None or empty."""
    test_id: str
    kind: Literal["expressions", "elements"]
    #: The claim that won the latest round; None until it is known.
    claim_id: str | None
    #: ``elements``: the way of telling that won; None for ``expressions`` and until it is known.
    expression_id: str | None = None
    #: ``elements``: the element that changes.
    element: LadderElement | None = None
    base_asset_version_ids: list[str] = Field(default_factory=list)
    versions: list[MarketingLadderElementVersionImages] = Field(default_factory=list)
    count: int
    images_each: int
    available: bool
    unavailable_reason: str | None
    #: ``elements``: the original's pictures that may not be exported, with why, as the round's own quote names them
    #: (#398). One is enough to stop the round, and no new picture takes its place. Empty for ``expressions``.
    not_exportable: list[MarketingTestRefusedAd] = Field(default_factory=list)
    execution_mode: Literal["byok", "mock"]
    maximum_cost: str
    currency: Literal["USD"]
    image_provider: str
    image_model: str
    ways_of_telling: list[MarketingLadderWayImages]
    steps: list[MarketingLadderGenerationStep]
