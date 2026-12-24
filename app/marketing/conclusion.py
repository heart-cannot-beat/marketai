"""What a product's Results view reads (ads-first step 3 design §5.1, §5.2, §5.9; #421).

One read per product: its test projects (``flow = "ads_test"``, ladder tests and step-2 tests alike; a test made
the earlier way never appears), the test to show, each round of it with the groups its latest evaluation
compared, where each group that met the cost per order stands with Localization, and every claim and way of
telling the product's tests have compared.

Every number is a round's latest evaluation's, read the way the ladder test page reads it (``ladder.outcomes``);
nothing is worked out again here. A test's latest round shows its result only while that evaluation is past the
wait for attribution and still reads the round's latest report: otherwise the page sends the reader to the test
page, because reading a result there evaluates, and this read evaluates nothing and writes nothing. The test
page reads only the latest round again, so an earlier round keeps its last result and says when its data changed
afterwards.
"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select

from . import ad_test_schedule, ad_tests, evidence_handoff, ladder
from .models import MarketingProjectRecord
from .service import MarketingError
from .workflow import evaluation_current

#: The statuses of a round whose result is still to come or to be read on the test page.
OPEN = ("ready", "report_missing", "waiting")
FINDING_KINDS = {"claims": "claim", "expressions": "expression"}


def _round(session, ctx, test, row, latest: bool) -> dict:
    """``MarketingConclusionRound`` plus ``mature`` -- whether the round's latest evaluation is past the wait for
    attribution, which is what makes a test one that has a result (design §5.2) -- and ``mode``. ``latest``: the
    round is its test's latest, the one the test page can read again."""
    snapshot = row.snapshot_json
    plan = snapshot["plan"]
    dates = ad_test_schedule.schedule(session, ctx, test, row)
    evaluation, read = ladder.evaluated(session, ctx, row)
    due = ad_test_schedule.today(row) >= dates["result_date"]
    current = read is not None and evaluation_current(session, ctx, row, evaluation)
    if read is not None and (current or not latest):
        status = "read"
    elif latest and due and ad_test_schedule.report_confirmed(session, ctx, row):
        status = "ready"
    elif row.state == "closed":
        status = "no_result"
    else:
        status = "report_missing" if due else "waiting"
    shown = read if status == "read" else None
    return {"id": row.id, "ordinal": row.ordinal,
            "compares": ladder.COMPARES[plan["stage"]] if ladder.is_ladder(test) else ad_tests.comparison(plan),
            "metric": plan["rules"]["business_metric"],
            "attribution_window": snapshot.get("attribution_window", ladder.SEVEN_DAY_CLICK),
            "start_date": dates["effective_start_date"], "end_date": dates["effective_end_date"],
            "result_date": dates["result_date"], "status": status, "outdated": status == "read" and not current,
            "mature": read is not None, "mode": row.execution_mode,
            "result": shown["result"] if shown else None,
            "why_not_separated": shown["why_not_separated"] if shown else None,
            "groups": shown["groups"] if shown else []}


def _summary(test, views: list[dict]) -> dict:
    """``MarketingConclusionSummary`` from the rounds that are ``read``. A ladder test's is the test page's own
    ``standing``. A step-2 test has none: every round of it is judged by orders, so a group that met the cost
    per order in any round counts, and otherwise its latest read round says how close it is."""
    read = [view for view in views if view["status"] == "read"]
    if ladder.is_ladder(test):
        return {**ladder.standing(read), "remaining": None}
    passed = [{**group, "round_id": view["id"], "ordinal": view["ordinal"]} for view in read
              for group in view["groups"] if group["goal"] == "meets_goal"]
    if passed:
        passed.sort(key=lambda group: (Decimal(group["estimate"]), group["ordinal"]))
        return {"kind": "passed_by_orders", "metric": "cpa", "groups": passed, "remaining": None}
    if not read:
        return {"kind": "none", "metric": None, "groups": [], "remaining": None}
    latest = max(read, key=lambda view: view["ordinal"])
    unclear = [group for group in latest["groups"] if group["goal"] == "not_clear"]
    if not unclear:
        return {"kind": "none_passed", "metric": latest["metric"], "groups": [], "remaining": None}
    short = [group["remaining"] for group in unclear if group["remaining"]]
    return {"kind": "not_clear", "metric": latest["metric"], "groups": [], "remaining": min(short) if short else None}


def _handoffs(session, ctx, rows: dict, views: list[dict]) -> list[dict]:
    """Where each group of the test stands with Localization (``evidence_handoff.group_standings``), newest round
    first: the groups that met the cost per order in a ``read`` round, and any group with a handoff written,
    which is said even when its group no longer passes or its round is waiting to be read again (design §5.7)."""
    versions = evidence_handoff.handoff_versions(session, ctx)
    handed = {(evidence_handoff.origin(version) or {}).get("round_id") for version in versions}
    found = []
    for view in views:
        if view["metric"] != "cpa":
            continue
        passed = {group["id"]: group["label"] for group in view["groups"] if group["goal"] == "meets_goal"}
        if not passed and view["id"] not in handed:
            continue
        standings = evidence_handoff.group_standings(session, ctx, rows[view["id"]], list(passed), versions)
        found += [{"round_id": view["id"], "ordinal": view["ordinal"], "group_id": group_id,
                   **standing, "label": passed.get(group_id) or standing["label"]}
                  for group_id, standing in standings.items()]
    return found


def _open(view: dict) -> dict | None:
    if view["status"] not in OPEN:
        return None
    return {"ordinal": view["ordinal"], "result_date": view["result_date"], "status": view["status"]}


def _shown(view: dict) -> dict:
    return {key: value for key, value in view.items() if key not in ("mature", "mode")}


def conclusion(session, ctx, product_id: str, test_id: str | None = None) -> dict:
    """``MarketingProductConclusion``. ``product_id`` is the product's ``prod_`` id or its Library entry id; a
    product this Workspace does not have is not found, so another Workspace learns nothing about it. ``test_id``
    chooses among the product's tests that have a result; any other id is not found."""
    product = ad_tests._product(session, ctx, product_id)
    tests = session.scalars(select(MarketingProjectRecord).where(
        MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.product_id == product,
        MarketingProjectRecord.flow == ad_tests.FLOW)
        .order_by(MarketingProjectRecord.created_at.desc(), MarketingProjectRecord.id.desc())).all()
    rounds = ad_tests._rounds(session, ctx, [test.id for test in tests])
    tests = [test for test in tests if rounds.get(test.id)]
    # Each test's rounds, newest first.
    views = {test.id: [_round(session, ctx, test, row, row is rounds[test.id][-1]) for row in reversed(rounds[test.id])]
             for test in tests}
    started = {test.id: views[test.id][-1]["start_date"] for test in tests}
    reported = [test for test in tests if any(view["mature"] for view in views[test.id])]
    if test_id is not None and all(test.id != test_id for test in reported):
        raise MarketingError("marketing_test_not_found", "找不到这次测试。", 404)

    empty, waiting, chosen = None, None, None
    if not tests:
        empty = "no_tests"
    elif not reported:
        running = ad_tests.in_progress(session, ctx, product)
        latest = views[running.id][0] if running is not None and running.id in views else None
        if latest is not None and (still := _open(latest)) is not None:
            empty = "waiting"
            waiting = {**still, "test_id": running.id,
                       "package_made": rounds[running.id][-1].state != "reviewing"}
        else:
            empty = "none_reported"
    else:
        test = next((item for item in reported if item.id == test_id), reported[0])
        rows = {row.id: row for row in rounds[test.id]}
        latest = views[test.id][0]
        chosen = {"id": test.id, "ladder": ladder.is_ladder(test),
                  "execution_mode": rounds[test.id][-1].execution_mode, "currency": test.plan_json["currency"],
                  "target_cost": ad_tests.plan_summary(test.plan_json, test.ladder_json)["target_cost"],
                  "ended": all(row.state == "closed" for row in rounds[test.id]),
                  "summary": _summary(test, views[test.id]), "open_round": _open(latest),
                  "rounds": [_shown(view) for view in views[test.id]],
                  "handoffs": _handoffs(session, ctx, rows, views[test.id])}

    findings = [{"kind": FINDING_KINDS[view["compares"]], "label": group["label"], "metric": view["metric"],
                 "outcome": group["outcome"], "goal": group["goal"], "test_id": test.id,
                 "started_on": started[test.id], "round_id": view["id"], "ordinal": view["ordinal"],
                 "execution_mode": view["mode"]}
                for test in tests for view in views[test.id]
                if view["status"] == "read" and view["compares"] in FINDING_KINDS for group in view["groups"]]
    return {"product_id": product, "empty": empty, "waiting": waiting,
            "tests": [{"id": test.id, "started_on": started[test.id], "rounds": len(rounds[test.id]),
                       "execution_mode": rounds[test.id][-1].execution_mode} for test in reported],
            "test": chosen, "findings": findings}
