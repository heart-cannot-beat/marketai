"""Authenticated v1 endpoints for test projects (ADR 0019, #247).

A test's rounds are read and driven by round id through ``api.py``; these endpoints read the test itself,
quote a test of the kept ads of ads-first ideas before it starts (#248), start it (#249), and list a
product's test history (#255).
"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Request, Response

from app.adapters.persistence.database import tenant_session
from app.generation.v1_router import _idempotency_key, _resource_command
from app.platform.etag import extract_if_match, set_etag
from app.platform.http_identity import request_tenant_context
from app.platform.tenancy import TenantContext
from . import ad_test_schedule, ad_tests, conclusion, ideas, ladder, ladder_generation, ladder_rounds, workflow
from .ad_tests_contracts import (EndMarketingLadder, EndMarketingTestRoundEarly, MarketingClaimResults, MarketingLadder, MarketingLadderAnswers, MarketingLadderQuote,
    MarketingLadderCap, MarketingLadderGenerationAnswers, MarketingLadderGenerationQuote, MarketingLadderRoundAnswers, MarketingLadderRoundQuote, RaiseMarketingTestCap,
    MarketingTestAnswers, MarketingTestDetail, MarketingTestHistory, MarketingTestQuote, MarketingTestResult, MarketingTestRoundSchedule, MoveMarketingTestStart,
    StartMarketingLadder, StartMarketingLadderRound, StartMarketingTest)
from .conclusion_contracts import MarketingProductConclusion
from .service import MarketingError

router = APIRouter(prefix="/marketing/tests", tags=["marketing"])


@router.get("", operation_id="list_marketing_tests", response_model=MarketingTestHistory)
def list_tests(product_id: str = Query(min_length=1, max_length=64),
               ctx: TenantContext = Depends(request_tenant_context)):
    """A product's tests, newest first, each round with its report uploads and corrections, and the tests made
    the earlier way that stand for the product."""
    with tenant_session(ctx) as session:
        return ad_tests.history(session, ctx, product_id)


@router.get("/{test_id}", operation_id="get_marketing_test", response_model=MarketingTestDetail)
def get_test(test_id: str, response: Response, ctx: TenantContext = Depends(request_tenant_context)):
    """A test of this workspace: where its ads came from, its plan at a glance and its rounds."""
    with tenant_session(ctx) as session:
        row = ad_tests.get_test(session, ctx, test_id)
        set_etag(response, row.revision)
        return ad_tests.detail(session, ctx, row)


@router.get("/{test_id}/ladder", operation_id="get_marketing_ladder", response_model=MarketingLadder)
def get_ladder(test_id: str, response: Response, ctx: TenantContext = Depends(request_tenant_context)):
    """Each round's outcome, what may follow it, the test's cap and the ads rejected after a round started. A test
    that is not a ladder test is a 404 (``marketing_ladder_not_found``)."""
    with tenant_session(ctx) as session:
        test = ad_tests.get_test(session, ctx, test_id)
        set_etag(response, test.revision)
        return ladder.ladder_dict(session, ctx, test)



@router.get("/{test_id}/ladder/round-quote", operation_id="get_marketing_ladder_round_quote",
            response_model=MarketingLadderRoundQuote)
def get_ladder_round_quote(test_id: str, answers: Annotated[MarketingLadderRoundAnswers, Query()],
                           ctx: TenantContext = Depends(request_tenant_context)):
    """What the next round of a ladder test would compare -- the ways of telling of the claim that won, one
    element of the way of telling that won, the best two again or new claims -- whether its budget is enough and
    fits what the test has left, and what starting costs at most (#320). Reads only; a reason the round cannot
    start is in the quote, not an error. A test that is not a ladder test is a 404 (``marketing_ladder_not_found``)."""
    with tenant_session(ctx) as session:
        return ladder_rounds.quote(session, ctx, ad_tests.get_test(session, ctx, test_id), answers)


@router.get("/{test_id}/ladder/generation-quote", operation_id="get_marketing_ladder_generation_quote",
            response_model=MarketingLadderGenerationQuote)
def get_ladder_generation_quote(test_id: str, answers: Annotated[MarketingLadderGenerationAnswers, Query()],
                                ctx: TenantContext = Depends(request_tenant_context)):
    """The most the pictures before the ways of telling are compared may cost -- a drafting call for new ways of
    telling of the claim that won, their pictures, the missing ones of the ways it has, and their checks (#317).
    Each is a separate paid call the page makes under its own quote. Reads only; a reason it cannot go on is in
    the quote, not an error. A test that is not a ladder test is a 404 (``marketing_ladder_not_found``)."""
    with tenant_session(ctx) as session:
        return ladder_generation.quote(session, ctx, ad_tests.get_test(session, ctx, test_id), answers)


@router.post("/{test_id}/ladder/rounds", operation_id="start_marketing_ladder_round", response_model=MarketingLadder,
             status_code=201, openapi_extra={"x-marketai-idempotent": True})
def start_ladder_round(test_id: str, body: StartMarketingLadderRound, request: Request, response: Response,
                       ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                       if_match: str | None = Header(default=None, alias="If-Match")):
    """Start the next round of a ladder test with the quote the page shows (#320): the latest round closes, the
    new round's plan is confirmed and frozen with every one of its ads in it as it is, and the "look together"
    check of each ad is admitted -- at most the quote's maximum. ``If-Match`` names the test's revision (the
    ladder's ETag). The response is the ladder, with the test's new revision as its ETag. Replaying the same key
    returns the same ladder. A test that is not a ladder test is a 404 (``marketing_ladder_not_found``)."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        test = _resource_command(session, ctx, request, key, "marketing.ladder.round", body.model_dump(mode="json"),
            lambda s: ladder_rounds.start(s, ctx, ad_tests.get_test(s, ctx, test_id), revision, body),
            lambda s, resource: ad_tests.get_test(s, ctx, resource))
        set_etag(response, test.revision)
        return ladder.ladder_dict(session, ctx, test)


@router.post("/{test_id}/cap", operation_id="raise_marketing_test_cap", response_model=MarketingLadderCap,
             openapi_extra={"x-marketai-idempotent": True})
def raise_test_cap(test_id: str, body: RaiseMarketingTestCap, request: Request, response: Response,
                   ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                   if_match: str | None = Header(default=None, alias="If-Match")):
    """Raise a ladder test's total media budget and maximum number of rounds (#320). Neither may be lower than now,
    at least one is higher, and the budget may not be under what the test has spent. Each raise is one record;
    no frozen round changes. ``If-Match`` names the test's revision (the ladder's ETag), which goes up by one. The
    response is the cap, with the new revision as its ETag. Replaying the same key returns the same cap. A test
    that is not a ladder test is a 404 (``marketing_ladder_not_found``)."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        test = _resource_command(session, ctx, request, key, "marketing.ladder.cap", body.model_dump(mode="json"),
            lambda s: ladder_rounds.raise_cap(s, ctx, ad_tests.get_test(s, ctx, test_id), revision, body),
            lambda s, resource: ad_tests.get_test(s, ctx, resource))
        set_etag(response, test.revision)
        return ladder.cap(session, ctx, test, ladder.latest(session, ctx, test).rows)


@router.post("/{test_id}/ladder/end", operation_id="end_marketing_ladder", response_model=MarketingLadder,
             openapi_extra={"x-marketai-idempotent": True})
def end_ladder(test_id: str, body: EndMarketingLadder, request: Request, response: Response,
               ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
               if_match: str | None = Header(default=None, alias="If-Match")):
    """Stop a ladder test here (#320): its latest round closes and the test ends. The round closes with only these
    ads (``asset_only``) when the test ran with real delivery and a group of an elements round passed by orders,
    else as stopped by the user; a round with its ad package is evaluated first. ``If-Match`` names the test's
    revision (the ladder's ETag), which goes up by one. The response is the ladder, with the new revision as its
    ETag. Replaying the same key returns the same ladder. A test that is not a ladder test is a 404
    (``marketing_ladder_not_found``)."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        test = _resource_command(session, ctx, request, key, "marketing.ladder.end", body.model_dump(mode="json"),
            lambda s: ladder_rounds.end(s, ctx, ad_tests.get_test(s, ctx, test_id), revision, body),
            lambda s, resource: ad_tests.get_test(s, ctx, resource))
        set_etag(response, test.revision)
        return ladder.ladder_dict(session, ctx, test)


def _test_round(session, ctx, test_id, round_id):
    """The test and one of its rounds; a round of another test or project is not found."""
    test = ad_tests.get_test(session, ctx, test_id)
    row = workflow.get_round(session, ctx, round_id)
    if row.project_id != test.id:
        raise MarketingError("round_not_found", "找不到这轮测试。", 404)
    return test, row


def _schedule_command(test_id, round_id, body, request, response, ctx, key, name, action):
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        def run(s):
            _, row = _test_round(s, ctx, test_id, round_id)
            workflow.mutate(s, ctx, row, revision)
            action(s, ctx, row, body)
            s.flush()
            return row
        row = _resource_command(session, ctx, request, key, name, body.model_dump(mode="json"), run,
                                lambda s, resource: _test_round(s, ctx, test_id, resource)[1])
        set_etag(response, row.revision)
        return ad_test_schedule.schedule(session, ctx, ad_tests.get_test(session, ctx, test_id), row)


@router.post("/{test_id}/rounds/{round_id}/start-date", operation_id="change_marketing_test_start",
             response_model=MarketingTestRoundSchedule, openapi_extra={"x-marketai-idempotent": True})
def change_start(test_id: str, round_id: str, body: MoveMarketingTestStart, request: Request, response: Response,
                 ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                 if_match: str | None = Header(default=None, alias="If-Match")):
    """Move the round's start to the day the ads went live, before its first report is confirmed (#253)."""
    return _schedule_command(test_id, round_id, body, request, response, ctx, key, "marketing.test.move_start",
                             ad_test_schedule.move_start)


@router.post("/{test_id}/rounds/{round_id}/end", operation_id="end_marketing_test_round_early",
             response_model=MarketingTestRoundSchedule, openapi_extra={"x-marketai-idempotent": True})
def end_round_early(test_id: str, round_id: str, body: EndMarketingTestRoundEarly, request: Request, response: Response,
                    ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                    if_match: str | None = Header(default=None, alias="If-Match")):
    """Record the last day the ads ran; the result can be read once the attribution lag after it has passed (#253)."""
    return _schedule_command(test_id, round_id, body, request, response, ctx, key, "marketing.test.end_early",
                             ad_test_schedule.end_early)


@router.get("/{test_id}/rounds/{round_id}/result", operation_id="get_marketing_test_result",
            response_model=MarketingTestResult)
def get_result(test_id: str, round_id: str, response: Response, ctx: TenantContext = Depends(request_tenant_context)):
    """The round's schedule and minimal result: each compared group met the goal, missed it or cannot tell yet,
    and how many orders it is short. Reading it never evaluates; "see the result" evaluates the round first."""
    with tenant_session(ctx) as session:
        test, row = _test_round(session, ctx, test_id, round_id)
        set_etag(response, row.revision)
        return ad_test_schedule.result(session, ctx, test, row)


#: What a product's tests have found is read by product, not by test (#421).
conclusion_router = APIRouter(prefix="/marketing/conclusion", tags=["marketing"])


@conclusion_router.get("", operation_id="get_marketing_product_conclusion", response_model=MarketingProductConclusion)
def get_product_conclusion(product_id: str = Query(min_length=1, max_length=64),
                           test_id: str | None = Query(default=None, min_length=1, max_length=64),
                           ctx: TenantContext = Depends(request_tenant_context)):
    """What the product's tests have found so far, for its Results view (step 3 design §5.2): the test to show --
    the one asked for, else the newest that has a result --, each round's groups as its latest evaluation left
    them, where each group that met the cost per order stands with Localization, and the claims and ways of
    telling compared so far. Tests made the earlier way never appear. Reading evaluates nothing and writes
    nothing; a product or test this workspace does not have is a 404."""
    with tenant_session(ctx) as session:
        return conclusion.conclusion(session, ctx, product_id, test_id)


#: Taking the kept ads of ads-first ideas to a test starts from the ideas (#248).
ideas_router = APIRouter(prefix="/marketing/ideas", tags=["marketing"])


@ideas_router.get("/{project_id}/test-quote", operation_id="get_marketing_test_quote", response_model=MarketingTestQuote)
def get_test_quote(project_id: str, answers: Annotated[MarketingTestAnswers, Query()],
                   ctx: TenantContext = Depends(request_tenant_context)):
    """What a test of these ideas' kept ads would compare, whether the round's budget is enough for a verdict,
    when the result is due and what starting costs at most. Reads only; the start command confirms its hash."""
    with tenant_session(ctx) as session:
        return ad_tests.quote(session, ctx, ideas.get_ideas_project(session, ctx, project_id), answers)


@ideas_router.get("/{project_id}/ladder-quote", operation_id="get_marketing_ladder_quote",
                  response_model=MarketingLadderQuote)
def get_ladder_quote(project_id: str, answers: Annotated[MarketingLadderAnswers, Query()],
                     ctx: TenantContext = Depends(request_tenant_context)):
    """What the claims round of a ladder test of these ideas' passed ads would compare, whether the round's
    budget is enough, what the three rounds are estimated to cost and what starting costs at most. Reads only."""
    with tenant_session(ctx) as session:
        return ladder.quote(session, ctx, ideas.get_ideas_project(session, ctx, project_id), answers)


@ideas_router.get("/{project_id}/claim-results", operation_id="list_marketing_claim_results",
                  response_model=MarketingClaimResults)
def list_claim_results(project_id: str, ctx: TenantContext = Depends(request_tenant_context)):
    """Which claims-round of a ladder test each claim of these ideas reached and how it did (#319). Reads only."""
    with tenant_session(ctx) as session:
        return ladder.claim_results(session, ctx, ideas.get_ideas_project(session, ctx, project_id))


@ideas_router.post("/{project_id}/tests", operation_id="start_marketing_test", response_model=MarketingTestDetail,
                   status_code=201, openapi_extra={"x-marketai-idempotent": True})
def start_test(project_id: str, body: StartMarketingTest, request: Request, response: Response,
               ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
               if_match: str | None = Header(default=None, alias="If-Match")):
    """Start a test of these ideas' kept ads with the quote the page shows (#249): the test project and its
    confirmed plan, its frozen round with every kept ad in it as it is, and the "look together" check of each ad
    -- at most the quote's maximum. ``If-Match`` names the ideas' revision; the ideas themselves do not change.
    Replaying the same key returns the same test."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        row = _resource_command(session, ctx, request, key, "marketing.test.start", body.model_dump(mode="json"),
            lambda s: ad_tests.start(s, ctx, ideas.get_ideas_project(s, ctx, project_id), revision, body),
            lambda s, resource: ad_tests.get_test(s, ctx, resource))
        set_etag(response, row.revision)
        return ad_tests.detail(session, ctx, row)


@ideas_router.post("/{project_id}/ladder", operation_id="start_marketing_ladder", response_model=MarketingTestDetail,
                   status_code=201, openapi_extra={"x-marketai-idempotent": True})
def start_ladder(project_id: str, body: StartMarketingLadder, request: Request, response: Response,
                 ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                 if_match: str | None = Header(default=None, alias="If-Match")):
    """Start a ladder test of these ideas' passed ads with the quote the page shows (#318): the test project and
    its confirmed plan, its frozen claims round with every passed ad in it as it is, and the "look together"
    check of each ad -- at most the quote's maximum. ``If-Match`` names the ideas' revision; the ideas themselves
    do not change. Replaying the same key returns the same test."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        row = _resource_command(session, ctx, request, key, "marketing.ladder.start", body.model_dump(mode="json"),
            lambda s: ad_tests.start_ladder(s, ctx, ideas.get_ideas_project(s, ctx, project_id), revision, body),
            lambda s, resource: ad_tests.get_test(s, ctx, resource))
        set_etag(response, row.revision)
        return ad_tests.detail(session, ctx, row)


# A test round's full reports (#251): kept as uploaded, counted by day and Meta ad, latest confirmed first.
from fastapi import Header, Request

from app.generation.v1_router import _idempotency_key, _resource_command
from app.platform.etag import extract_if_match
from . import ad_test_reports, workflow
from .ad_test_reports_contracts import MarketingTestReport, PreviewTestReport
from .workflow_contracts import BatchCommand


def _report_command(test_id, round_id, body, request, response, ctx, key, name, action):
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        def run(s):
            _, row = ad_test_reports.test_round(s, ctx, test_id, round_id)
            # Data may still come back after a round has ended, as for any round.
            workflow.mutate(s, ctx, row, revision, allow_closed_evidence=True)
            batch = action(s, ctx, row, body)
            s.flush()
            return batch

        def replay(s, batch_id):
            return workflow.scoped(s, ctx, workflow.Batch, id=batch_id)[0]
        batch = _resource_command(session, ctx, request, key, name, body.model_dump(mode="json"), run, replay)
        _, row = ad_test_reports.test_round(session, ctx, test_id, round_id)
        set_etag(response, row.revision)
        return ad_test_reports.report(session, ctx, row, batch)


@router.post("/{test_id}/rounds/{round_id}/report/preview", operation_id="preview_marketing_test_report",
             response_model=MarketingTestReport, status_code=201, openapi_extra={"x-marketai-idempotent": True})
def preview_test_report(test_id: str, round_id: str, body: PreviewTestReport, request: Request, response: Response,
                        ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                        if_match: str | None = Header(default=None, alias="If-Match")):
    """Upload Meta's report from the test's start to today: what it would count, replace and leave out."""
    return _report_command(test_id, round_id, body, request, response, ctx, key,
                           "marketing.test_report_preview", ad_test_reports.preview)


@router.post("/{test_id}/rounds/{round_id}/report/confirm", operation_id="confirm_marketing_test_report",
             response_model=MarketingTestReport, openapi_extra={"x-marketai-idempotent": True})
def confirm_test_report(test_id: str, round_id: str, body: BatchCommand, request: Request, response: Response,
                        ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                        if_match: str | None = Header(default=None, alias="If-Match")):
    """Count an uploaded report: for each day and Meta ad it has, it replaces what an earlier report said."""
    return _report_command(test_id, round_id, body, request, response, ctx, key,
                           "marketing.test_report_confirm", ad_test_reports.confirm)


# A test round's numbers so far, recorded deviations and changed ads (#254).
from . import ad_test_progress
from .ad_test_progress_contracts import MarketingTestProgress, RecordMarketingTestDeviation


# exclude_unset keeps adds_to_cart / cost_per_add_to_cart out unless include_adds_to_cart=true; so any new field with
# a default must be set by progress(), or it silently drops from this route and record_deviation below.
@router.get("/{test_id}/rounds/{round_id}/progress", operation_id="get_marketing_test_progress",
            response_model=MarketingTestProgress, response_model_exclude_unset=True)
def get_progress(test_id: str, round_id: str, response: Response, include_adds_to_cart: bool = False,
                 ctx: TenantContext = Depends(request_tenant_context)):
    """Each compared group's spend, orders, cost per order and missing orders so far -- not a conclusion --, the
    recorded deviations and the ads the ideas changed since the test started. Reading it evaluates nothing.
    ``include_adds_to_cart=true`` adds each group's adds to cart and cost per add to cart (#316), and on a round judged by that cost each group's adds still needed
    (``remaining_adds_to_cart``) and the protocol's minimum (``min_adds_to_cart``)."""
    with tenant_session(ctx) as session:
        test, row = _test_round(session, ctx, test_id, round_id)
        set_etag(response, row.revision)
        return ad_test_progress.progress(session, ctx, test, row, include_adds_to_cart=include_adds_to_cart)


@router.post("/{test_id}/rounds/{round_id}/deviations", operation_id="record_marketing_test_deviation",
             response_model=MarketingTestProgress, response_model_exclude_unset=True, status_code=201,
             openapi_extra={"x-marketai-idempotent": True})
def record_deviation(test_id: str, round_id: str, body: RecordMarketingTestDeviation, request: Request, response: Response,
                     ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                     if_match: str | None = Header(default=None, alias="If-Match")):
    """Record that these ads ran differently from the plan; the groups holding them draw no conclusion this round."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        def run(s):
            _, row = _test_round(s, ctx, test_id, round_id)
            # What ran differently can come to light at any time, also once the round has ended (design §5.7).
            workflow.mutate(s, ctx, row, revision, allow_closed_evidence=True)
            deviation = ad_test_progress.record(s, ctx, row, body)
            s.flush()
            return deviation

        def replay(s, deviation_id):
            return workflow.scoped(s, ctx, ad_test_progress.Deviation, id=deviation_id)[0]
        _resource_command(session, ctx, request, key, "marketing.test.record_deviation", body.model_dump(mode="json"),
                          run, replay)
        test, row = _test_round(session, ctx, test_id, round_id)
        set_etag(response, row.revision)
        return ad_test_progress.progress(session, ctx, test, row)


# Which ad each Meta ad of a test round shows (#252): suggested from a report's ad names, confirmed at once.
from .ad_test_reports_contracts import (ConfirmMarketingTestBindings, MarketingTestBindings,
                                        MarketingTestBindingSuggestions, SuggestMarketingTestBindings)


@router.post("/{test_id}/rounds/{round_id}/bindings/suggest", operation_id="suggest_marketing_test_bindings",
             response_model=MarketingTestBindingSuggestions)
def suggest_test_bindings(test_id: str, round_id: str, body: SuggestMarketingTestBindings, response: Response,
                          ctx: TenantContext = Depends(request_tenant_context)):
    """Read an uploaded report's ad names: the ad of this round's package each Meta ad's short key names, and
    the Meta ads left for the user to choose or skip. Reads only; nothing is stored."""
    with tenant_session(ctx) as session:
        _, row = ad_test_reports.test_round(session, ctx, test_id, round_id)
        set_etag(response, row.revision)
        return ad_test_reports.suggest_bindings(session, ctx, row, body)


@router.post("/{test_id}/rounds/{round_id}/bindings", operation_id="confirm_marketing_test_bindings",
             response_model=MarketingTestBindings, openapi_extra={"x-marketai-idempotent": True})
def confirm_test_bindings(test_id: str, round_id: str, body: ConfirmMarketingTestBindings, request: Request,
                          response: Response, ctx: TenantContext = Depends(request_tenant_context),
                          key: str = Depends(_idempotency_key),
                          if_match: str | None = Header(default=None, alias="If-Match")):
    """Confirm which ad each Meta ad shows, all at once: every match is written or none. Before the round's
    first report is confirmed a match may be changed or taken away (a new record; the old one stays);
    afterwards a match may only be added."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        def run(s):
            _, row = ad_test_reports.test_round(s, ctx, test_id, round_id)
            # A Meta ad added after the round ended may still be matched, as for any round.
            workflow.mutate(s, ctx, row, revision, allow_closed_evidence=True)
            ad_test_reports.confirm_bindings(s, ctx, row, body)
            s.flush()
            return row
        row = _resource_command(session, ctx, request, key, "marketing.test_bindings_confirm",
                                body.model_dump(mode="json"), run,
                                lambda s, resource: ad_test_reports.test_round(s, ctx, test_id, resource)[1])
        set_etag(response, row.revision)
        return ad_test_reports.bindings_view(session, ctx, row)


# After the "look together" checks (#250): the round's review of each kept ad and its ad package; or cancelling the
# test before its package is made.
from .ad_tests_contracts import CancelMarketingTest, CompleteMarketingTestStart, MarketingTestPackage


@router.post("/{test_id}/package", operation_id="complete_marketing_test_start", response_model=MarketingTestPackage,
             response_model_exclude_none=True, openapi_extra={"x-marketai-idempotent": True})
def complete_test_start(test_id: str, body: CompleteMarketingTestStart, request: Request, response: Response,
                        ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                        if_match: str | None = Header(default=None, alias="If-Match")):
    """Once every "look together" check has its result: record the round's review of each kept ad -- each passed
    check with the evidence it stands on, the findings the user accepted with their reason -- and request its ad
    package. ``If-Match`` names the round's revision and ``round_id``, when sent, the round the page shows (a
    page on an earlier round of a ladder test is ``stale_round_revision``). Safe to send again: once the package
    exists, it is returned whatever else is sent."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        def run(s):
            row = ad_tests.complete_start(s, ctx, ad_tests.get_test(s, ctx, test_id), revision, body)
            s.flush()
            return row
        row = _resource_command(session, ctx, request, key, "marketing.test.package", body.model_dump(mode="json"), run,
                                lambda s, resource: _test_round(s, ctx, test_id, resource)[1])
        set_etag(response, row.revision)
        return ad_tests.package(session, ctx, ad_tests.get_test(session, ctx, test_id), row)


@router.post("/{test_id}/cancel", operation_id="cancel_marketing_test", response_model=MarketingTestDetail,
             openapi_extra={"x-marketai-idempotent": True})
def cancel_test(test_id: str, body: CancelMarketingTest, request: Request, response: Response,
                ctx: TenantContext = Depends(request_tenant_context), key: str = Depends(_idempotency_key),
                if_match: str | None = Header(default=None, alias="If-Match")):
    """Cancel the test before its ad package is made: its round ends as stopped by the user and is kept, so the
    product has no test in progress; a ladder test ends with it. ``If-Match`` names the round's revision and
    ``round_id``, when sent, the round the page shows (a page on an earlier round of a ladder test is
    ``stale_round_revision``); the response is the test, with its own revision as the ETag."""
    revision = extract_if_match(request)
    with tenant_session(ctx) as session:
        def run(s):
            row = ad_tests.cancel(s, ctx, ad_tests.get_test(s, ctx, test_id), revision, body)
            s.flush()
            return row
        _resource_command(session, ctx, request, key, "marketing.test.cancel", body.model_dump(mode="json"), run,
                          lambda s, resource: _test_round(s, ctx, test_id, resource)[1])
        test = ad_tests.get_test(session, ctx, test_id)
        set_etag(response, test.revision)
        return ad_tests.detail(session, ctx, test)
