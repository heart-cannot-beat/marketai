"""The next round of a ladder test (#320): what it compares, what it costs and whether it can start, and starting it.

Each ladder here runs through the real endpoints on the ads a Controlled Mock first batch made for Acme Charge
Home (``tests.test_marketing_ideas_export``): claim a1 is told two ways (c1_1, c1_2), so are a2 (c2_1, c2_2) and
a3 (c3_1, c3_2). Its first round starts on 2025-01-01 for 7 days, its package is made, each of its ads is matched
to a Meta ad, a 7-day report is confirmed and the round is evaluated. No paid call is made: a real (BYOK) ladder's
ads, versions and checks answer from the fake models of the BYOK first batch, and each of its rounds starts on a
day before its start date.
"""
import threading
import unittest
from contextlib import contextmanager
from copy import deepcopy
from datetime import date, datetime, time, timezone
from decimal import Decimal
from typing import get_args
from unittest.mock import AsyncMock, patch

from sqlalchemy import func, select

from app import config
from app.marketing.ad_tests_contracts import (EndMarketingLadder, MarketingLadder, MarketingLadderCap,
                                              MarketingLadderRoundAnswers, MarketingLadderRoundQuote,
                                              RaiseMarketingTestCap, StartMarketingLadderRound)
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AuditEventRecord, new_id
from app.entitlements.cost_models import SpendReservationRecord
from app.generation.review import create_review
from app.marketing import ad_test_plans, ladder, ladder_rounds, workflow
from app.marketing.ai_qc_models import MarketingAIQCRecord
from app.marketing.ideas_contracts import Ideas
from app.marketing.models import MarketingProjectRecord, MarketingRevisionRecord
from app.marketing.reuse import IDEAS
from app.marketing.service import MarketingError
from app.marketing.workflow_models import MarketingCreativeReuseRecord, MarketingHandoffRecord, MarketingRoundRecord
from tests.test_marketing_adds_to_cart import SETTING, AddsToCartRoundFixtures
from tests.test_marketing_first_batch import check_report
from tests.test_marketing_ladder import ladder_row
from tests.test_marketing_ladder_read import LadderReading
from tests.test_marketing_ladder_start import LadderFixtures
from tests.test_marketing_test_schedule import ScheduleFixtures, days

#: The passed ads of the first round: both ways of telling claims a1 and a2.
CLAIMS_AB = ("c1_1", "c1_2", "c2_1", "c2_2")
#: The Meta ad account ``csv()`` reports for.
ACCOUNT = "act_123"
#: What Meta's attribution setting column says for an orders round's 7-day click or 1-day view.
SEVEN_DAY = "7-day click or 1-day view"


class NextRoundFixtures(LadderReading, LadderFixtures):
    round_row = ScheduleFixtures.round_row
    evaluate = ScheduleFixtures.evaluate
    adds_report = AddsToCartRoundFixtures.adds_report

    def started(self, passed=CLAIMS_AB, *, mode="mock", **answers) -> tuple[dict, dict]:
        """A ladder of the Acme Charge Home ads ``passed``, its first round from 2025-01-01 for 7 days."""
        project = self.exportable(mode)
        self.pass_ads(project, *passed)
        with self.today(date(2024, 12, 20), mode):
            return self.start_ladder(project, start_date="2025-01-01", **answers), project

    @contextmanager
    def today(self, day: date, mode: str):
        """``day`` is today while a real (BYOK) round is quoted and frozen, so its start date is not in the past (as
        ``test_byok_two_rounds_new_execution_can_confirm_reusable_combination`` does): the first round's quote, the
        next round's quote and the freeze each read it. The round a start closes is evaluated then too, so ``day``
        is after its attribution lag. Controlled Mock rounds keep today."""
        if mode != "byok":
            yield
            return
        now = datetime.combine(day, time(12), tzinfo=timezone.utc)
        with patch("app.adapters.persistence.models.utcnow", return_value=now), \
                patch("app.marketing.ladder_rounds.utcnow", return_value=now), \
                patch("app.marketing.workflow.utcnow", return_value=now):
            yield

    def play(self, test_id, daily) -> dict:
        """The test's current round played out: its checks answered and package made, each package entry matched
        to its own Meta ad, a report of the round's days confirmed and the round evaluated. ``daily(entry, group)``
        is what the entry's Meta ad does each day (``adds_to_cart`` or ``purchases``); the round's metric says
        which one the report has."""
        test = self.client.get(f"/api/v1/marketing/tests/{test_id}").json()
        self.answer_checks(test)
        self.package_test(test)
        self.drain(job_types=("marketing.export",))
        row = self.round_row(test["current_round_id"])
        group_of = {cid: g["id"] for g in row["snapshot"]["plan"]["groups"] for cid in g["combination_ids"]}
        entries = {f"{row['ordinal']}{n:03d}": entry for n, entry in enumerate(row["handoff"]["entries"], 1)}
        response = self.client.post(
            f"/api/v1/marketing/tests/{test_id}/rounds/{row['id']}/bindings", headers=self.headers(row["revision"]),
            json={"ad_account_id": ACCOUNT, "bindings": [{"ad_id": ad, "entry_id": e["entry_id"]} for ad, e in entries.items()]})
        self.assertEqual(response.status_code, 200, response.text)
        start, end = date.fromisoformat(row["start_date"]), date.fromisoformat(row["end_date"])
        report_days = days(start, (end - start).days + 1)
        each = {ad: daily(e, group_of[e["combination_id"]]) for ad, e in entries.items()}
        if row["snapshot"]["plan"]["rules"]["business_metric"] == "cpa":
            self.orders_report(test_id, row["id"], report_days, {ad: d.get("purchases", "1") for ad, d in each.items()},
                               {ad: d.get("spend_times", 1) for ad, d in each.items()})
        else:
            _, confirmed = self.adds_report(test_id, row["id"], report_days,
                                            {ad: d.get("adds_to_cart", "4") for ad, d in each.items()},
                                            times={ad: d.get("spend_times", 1) for ad, d in each.items()})
            self.assertEqual(confirmed, 200)
        self.evaluate(row["id"])
        return self.round_row(row["id"])

    def deliver(self, test_id, adds_by_combination: dict[str, str]) -> dict:
        """``play`` in which each Meta ad adds to cart ``adds_by_combination[its combination]`` times a day (4 when
        not named)."""
        return self.play(test_id, lambda entry, _: {"adds_to_cart": adds_by_combination.get(entry["combination_id"], "4")})

    def round_result(self, test_id, by_group: dict[str, dict]) -> dict:
        """``play`` in which each Meta ad of a group does what ``by_group[its group id]`` says a day --
        ``{"adds_to_cart": "20"}`` on a claims or ways-of-telling round, ``{"purchases": "5"}`` on an elements
        round; ``"spend_times"`` multiplies its spend --, and of a group not named adds to cart 4 times or buys once."""
        return self.play(test_id, lambda _, group: by_group.get(group, {}))

    def orders_report(self, test_id, round_id, report_days, purchases: dict[str, str], times: dict[str, int] | None = None):
        """A confirmed report of an orders round: one row per day and Meta ad (spend 10 + the day's index, times
        ``times[ad]`` when given), ``purchases[ad]`` orders a day, with Meta's 7-day click or 1-day view attribution
        setting."""
        row, times = self.round_row(round_id), times or {}
        text = f"date,ad_id,spend,impressions,clicks,purchases,purchase_value,{SETTING}\n" + "".join(
            f"{day},{b['ad_id']},{(10 + index) * times.get(b['ad_id'], 1)},10000,100,{purchases[b['ad_id']]},300,{SEVEN_DAY}\n"
            for index, day in enumerate(report_days) for b in row["bindings"])
        path = f"/api/v1/marketing/tests/{test_id}/rounds/{round_id}/report"
        preview = self.client.post(f"{path}/preview", headers=self.headers(row["revision"]),
                                   json={**self.csv(row, csv_text=text), "source_mode": "customer_file"})
        self.assertEqual(preview.status_code, 201, preview.text)
        self.assertEqual(preview.json()["issues"], [])
        confirmed = self.client.post(f"{path}/confirm", headers=self.headers(int(preview.headers["etag"].strip('"'))),
                                     json={"batch_id": preview.json()["id"]})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)

    def start_round(self, test_id, quote=None, expect=201, key=None, revision=None, **answers) -> dict:
        """POST the next round with the quote the page shows (``answers`` change the quote's) and the test's
        revision as ``If-Match`` (``revision`` instead when given)."""
        sent = {"kind": "expressions", "round_budget": "200", "duration_days": 7, "start_date": "2025-02-01", **answers}
        quote = quote or self.round_quote(test_id, **answers)
        body = {"answers": {name: value for name, value in sent.items() if value is not None},
                "quote_hash": quote["quote_hash"],
                "asset_version_ids": sorted({i for s in quote["subjects"] for i in s["asset_version_ids"]})}
        StartMarketingLadderRound.model_validate(body)
        response = self.client.post(f"/api/v1/marketing/tests/{test_id}/ladder/rounds", json=body,
                                    headers=self.headers(revision or self.revision_of(test_id), key))
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 201:
            MarketingLadder.model_validate(response.json())
            self.assertEqual(response.headers["etag"], f'"{response.json()["revision"]}"')
            self.assertNotIn("location", response.headers)
        return response.json()

    def raise_cap(self, test_id, media_budget, max_small_rounds, expect=200, key=None, revision=None, note="") -> dict:
        """POST a raise of the test's cap with its revision as ``If-Match`` (``revision`` instead when given)."""
        body = {"media_budget": str(media_budget), "max_small_rounds": max_small_rounds, "note": note}
        RaiseMarketingTestCap.model_validate(body)
        response = self.client.post(f"/api/v1/marketing/tests/{test_id}/cap", json=body,
                                    headers=self.headers(revision or self.revision_of(test_id), key))
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingLadderCap.model_validate(response.json())
            self.assertEqual(response.headers["etag"], f'"{self.revision_of(test_id)}"')
            self.assertNotIn("location", response.headers)
        return response.json()

    def end_ladder(self, test_id, expect=200, key=None, revision=None, note="") -> dict:
        """POST "stop here" with the test's revision as ``If-Match`` (``revision`` instead when given)."""
        body = {"note": note}
        EndMarketingLadder.model_validate(body)
        response = self.client.post(f"/api/v1/marketing/tests/{test_id}/ladder/end", json=body,
                                    headers=self.headers(revision or self.revision_of(test_id), key))
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingLadder.model_validate(response.json())
            self.assertEqual(response.headers["etag"], f'"{response.json()["revision"]}"')
            self.assertNotIn("location", response.headers)
        return response.json()

    def audit_details(self, test_id, event_type) -> list[dict]:
        with tenant_session(self.context) as session:
            return session.scalars(select(AuditEventRecord.details_json).where(
                AuditEventRecord.workspace_id == self.context.workspace_id, AuditEventRecord.resource_id == test_id,
                AuditEventRecord.event_type == event_type)).all()

    def revision_of(self, test_id) -> int:
        with tenant_session(self.context) as session:
            return session.get(MarketingProjectRecord, test_id).revision

    def add_version(self, project, base, element, value, mode="mock") -> str:
        """A version of combination ``base`` that changes one element to ``value`` (English: it reaches the image
        model), with an exportable, passed image made in ``mode``; its combination id. Making versions is a later
        step's (L6), so the combination is written into the ideas here; its image is then made, checked, verified
        and passed through the endpoints, as any ad of the ideas."""
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            ideas_json = deepcopy(row.ideas_json)
            combination_id = f"{base}_v{len(ideas_json['combinations']) + 1}"
            original = next(c for c in ideas_json["combinations"] if c["id"] == base)
            ideas_json["combinations"].append({**deepcopy(original), "id": combination_id, "elements": {element: value}})
            row.ideas_json = ideas_json
        current = self.read_ideas(project)
        image = {"provider": "mock", "model": "mock-v1"} if mode == "mock" else {"provider": "openai",
                                                                                 "model": config.OPENAI_IMAGE_MODEL}
        prepared = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/generation-drafts",
                                    headers=self.headers(current["revision"]), json=image)
        self.assertEqual(prepared.status_code, 201, prepared.text)
        self.run_drafts([d["draft_id"] for d in prepared.json()["drafts"] if d["combination_id"] == combination_id])
        self.start_checks(project, mode)
        if mode == "mock":
            self.drain(job_types=("marketing.ai_qc",))
        else:
            self.run_checks(project, AsyncMock(side_effect=lambda provider, model, credential, inputs, images:
                                               check_report(inputs)))
        self.verify(project, ads=[combination_id])
        self.pass_ads(project, combination_id)
        self.assertEqual(self.ads(project)[combination_id]["status"], "exportable")
        return combination_id

    def add_picture(self, project, combination_id, mode="mock", colour=(90, 60, 30)) -> str:
        """Another exportable, passed image of ``combination_id`` made in ``mode``, through the endpoints as
        ``add_version`` makes one, in ``colour`` (pictures alike to the byte are checked together as one); its asset
        version id."""
        current = self.read_ideas(project)
        seen = {ad["asset_version_id"] for ad in current["ads"]}
        image = {"provider": "mock", "model": "mock-v1"} if mode == "mock" else {"provider": "openai",
                                                                                 "model": config.OPENAI_IMAGE_MODEL}
        prepared = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/generation-drafts",
                                    headers=self.headers(current["revision"]), json=image)
        self.assertEqual(prepared.status_code, 201, prepared.text)
        self.run_drafts([d["draft_id"] for d in prepared.json()["drafts"] if d["combination_id"] == combination_id],
                        colour=colour)
        [made] = [ad["asset_version_id"] for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] not in seen]
        self.start_checks(project, mode)
        if mode == "mock":
            self.drain(job_types=("marketing.ai_qc",))
        else:
            self.run_checks(project, AsyncMock(side_effect=lambda provider, model, credential, inputs, images:
                                               check_report(inputs)))
        self.verify(project, ads=[combination_id])
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{made}/qc",
                                    json={"decision": "passed", "reasons": [], "note": ""},
                                    headers={"Idempotency-Key": new_id("k")})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(next(ad["status"] for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] == made),
                         "exportable")
        return made

    def pictures(self, project, combination_id) -> list[str]:
        """The images of one combination of the ideas, oldest first."""
        return [ad["asset_version_id"] for ad in self.read_ideas(project)["ads"] if ad["combination_id"] == combination_id]

    def reuse_links(self, round_id) -> list:
        with tenant_session(self.context) as session:
            rows = session.scalars(select(MarketingCreativeReuseRecord).where(
                MarketingCreativeReuseRecord.workspace_id == self.context.workspace_id,
                MarketingCreativeReuseRecord.round_id == round_id)).all()
            for row in rows:
                session.expunge(row)
            return rows

    def written(self, test_id, project_id) -> tuple:
        """What a refused or read-only command must leave as it was: the test's and the ideas' revisions, the
        latest round's state and revision, and how many rounds, revisions, reuses, checks, reservations and audit
        events the Workspace has."""
        workspace = self.context.workspace_id
        with tenant_session(self.context) as session:
            tally = lambda record: session.scalar(select(func.count()).select_from(record).where(  # noqa: E731
                record.workspace_id == workspace))
            latest = session.scalars(select(MarketingRoundRecord).where(
                MarketingRoundRecord.workspace_id == workspace, MarketingRoundRecord.project_id == test_id)
                .order_by(MarketingRoundRecord.ordinal.desc()).limit(1)).first()
            return (session.get(MarketingProjectRecord, test_id).revision,
                    session.get(MarketingProjectRecord, project_id).revision, latest.state, latest.revision,
                    *(tally(record) for record in (MarketingRoundRecord, MarketingRevisionRecord,
                                                   MarketingCreativeReuseRecord, MarketingAIQCRecord,
                                                   SpendReservationRecord, AuditEventRecord)))

    def claims_round(self, adds_by_claim: dict[str, str], *, mode="mock", passed=CLAIMS_AB, **answers) -> tuple[dict, dict]:
        """``started()`` and its claims round delivered: each Meta ad of a claim named in ``adds_by_claim`` adds
        that many a day, the others 4. ``answers`` change the ladder's (``media_budget``, ``max_small_rounds``)."""
        test, project = self.started(passed, mode=mode, **answers)
        plan = self.round_row(test["current_round_id"])["snapshot"]["plan"]
        self.deliver(test["id"], {c["id"]: adds_by_claim[c["angle_id"]] for c in plan["combinations"]
                                  if c["angle_id"] in adds_by_claim})
        return test, project

    def elements_ladder(self, mode="mock", *, shared=False, **answers) -> tuple[dict, dict, dict]:
        """A ladder whose claim a1 won, then its way of telling c1_1, and whose elements round (scene) has started on
        2025-03-01, not yet played: the original against the driveway and garage versions of c1_1. With ``shared``
        c1_1 gets a second image before the ways-of-telling round, so it is in c1_1's group there and in the original
        here, which then has two ads, against the garage version. The test, the ideas and the elements round as
        read. ``answers`` change the ladder's."""
        test, project = self.claims_round({"a1": "20"}, mode=mode, **answers)
        if shared:
            self.add_picture(project, "c1_1", mode)
        with self.today(date(2025, 1, 20), mode):
            self.start_round(test["id"])
        ways = self.round_row(self.ladder(test["id"])["current_round_id"])
        [won] = [g["id"] for g in ways["snapshot"]["plan"]["groups"] if "c1_1" in g["combination_ids"]]
        self.round_result(test["id"], {won: {"adds_to_cart": "20"}})
        for value in ("garage",) if shared else ("driveway", "garage"):
            self.add_version(project, "c1_1", "scene", value, mode)
        with self.today(date(2025, 2, 20), mode):
            started = self.start_round(test["id"], kind="elements", element="scene", start_date="2025-03-01")
        return test, project, self.round_row(started["current_round_id"])

    def passed_alone(self) -> tuple[dict, dict, dict]:
        """A real (BYOK) ladder's elements round in which c1_1's ad met the orders goal on its own and its group did
        not: c1_1's first ad buys 3 times a day, its second ad beside it in the original spends 15 times as much and
        sells nothing, and the garage version sells nothing. The test, the ideas and the round as evaluated."""
        test, project, row = self.elements_ladder("byok", shared=True)
        first, second = self.pictures(project, "c1_1")
        daily = {first: {"purchases": "3"}, second: {"purchases": "0", "spend_times": 15}}
        return test, project, self.play(test["id"], lambda entry, _: daily.get(entry["asset_version_id"], {"purchases": "0"}))

    def round_quote(self, test_id, expect=200, **answers) -> dict:
        query = {"kind": "expressions", "round_budget": "200", "duration_days": 7, "start_date": "2025-02-01", **answers}
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder/round-quote",
                                   params={key: value for key, value in query.items() if value is not None})
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingLadderRoundQuote.model_validate(response.json())
            self.assertNotIn("etag", response.headers)
        return response.json()

    def language(self, project) -> str:
        return self.read_ideas(project)["ideas"]["strategy_language"]


class NextRoundQuoteTests(NextRoundFixtures):
    def test_after_a_claim_wins_its_ways_of_telling_are_quoted(self):
        test, project = self.claims_round({"a1": "20"})
        quote, ads, read = self.round_quote(test["id"]), self.ads(project), self.ladder(test["id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["not_exportable"], quote["not_passed"]),
                         (True, None, [], []))
        self.assertEqual((quote["kind"], quote["element"], quote["compares"], quote["metric"], quote["attribution_window"],
                          quote["attribution_lag_days"], quote["ordinal"], quote["execution_mode"], quote["test_revision"]),
                         ("expressions", None, "expressions", "cost_per_add_to_cart", "1d_click", 2, 2, "mock", 1))
        self.assertEqual([(s["angle_id"], s["combination_ids"], s["asset_version_ids"]) for s in quote["subjects"]],
                         [("a1", [c], [ads[c]["asset_version_id"]]) for c in ("c1_1", "c1_2")])
        self.assertEqual(len({s["expression_id"] for s in quote["subjects"]}), 2)
        one_image = ad_test_plans.LADDER_TEXT[self.language(project)]["expressions"]["one_image"]
        self.assertEqual([t for t in quote["limitations"] if t in {one_image.format(expression=s["title"])
                                                                   for s in quote["subjects"]}],
                         [one_image.format(expression=s["title"]) for s in quote["subjects"]])
        [won] = [g for g in read["rounds"][0]["groups"] if g["outcome"] == "won"]
        cost = Decimal(won["spend"]) / Decimal(won["adds_to_cart"])
        self.assertEqual((quote["estimate_source"], quote["estimated_cost"]), ("last_round", ad_test_plans.money(cost)))
        self.assertEqual([(s["budget"], s["expected"]) for s in quote["subjects"]], [("100.00", int(100 / cost))] * 2)
        self.assertEqual((quote["min_adds_to_cart"], quote["min_purchases"], quote["tier"], quote["target_cost"],
                          quote["round_budget"], quote["currency"], quote["duration_days"]),
                         (20, None, "enough", "40.00", "200.00", "USD", 7))
        self.assertEqual((quote["start_date"], quote["end_date"], quote["conclusion_date"], quote["account_timezone"]),
                         ("2025-02-01", "2025-02-07", "2025-02-10", "UTC"))
        self.assertEqual(quote["cap"], read["cap"])
        self.assertEqual((quote["checks"]["available"], quote["checks"]["quantity"]), (True, 2))
        self.assertIn("2", quote["question"])

    def test_without_a_winner_the_ways_of_telling_are_not_available(self):
        test, _ = self.claims_round({})
        first = self.ladder(test["id"])["rounds"][0]
        self.assertEqual((first["result"], first["top_two"]), ("no_conclusion", [g["id"] for g in first["groups"]]))
        ways = self.round_quote(test["id"])
        self.assertEqual((ways["available"], ways["unavailable_reason"], ways["subjects"]),
                         (False, "step_not_available", []))
        rerun = self.round_quote(test["id"], kind="rerun_top_two")
        self.assertEqual((rerun["available"], rerun["compares"], rerun["metric"], rerun["ordinal"]),
                         (True, "claims", "cost_per_add_to_cart", 2))
        # The two groups as the first round froze them: their names, combinations and images.
        self.assertEqual([(s["title"], s["combination_ids"], sorted(s["asset_version_ids"])) for s in rerun["subjects"]],
                         [(g["label"], g["combination_ids"], sorted(a["asset_version_id"] for a in g["ads"]))
                          for g in first["groups"]])
        spend = sum(Decimal(g["spend"]) for g in first["groups"])
        adds = sum(Decimal(g["adds_to_cart"]) for g in first["groups"])
        self.assertEqual((rerun["estimate_source"], rerun["estimated_cost"]), ("last_round", ad_test_plans.money(spend / adds)))
        elements = self.round_quote(test["id"], kind="elements", element="scene")
        self.assertEqual((elements["available"], elements["unavailable_reason"], elements["compares"], elements["metric"],
                          elements["attribution_window"], elements["min_purchases"]),
                         (False, "step_not_available", "elements", "cpa", "7d_click_1d_view", 20))

    def test_new_claims_bring_the_top_two_and_the_claims_never_tested(self):
        test, project = self.claims_round({})
        none = self.round_quote(test["id"], kind="new_claims")
        self.assertEqual((none["available"], none["unavailable_reason"]), (False, "no_new_claims"))
        self.pass_ads(project, "c3_1")
        quote, ads = self.round_quote(test["id"], kind="new_claims"), self.ads(project)
        self.assertEqual((quote["available"], quote["compares"], quote["ordinal"]), (True, "claims", 2))
        self.assertEqual([(s["angle_id"], s["expression_id"], sorted(s["asset_version_ids"])) for s in quote["subjects"]],
                         [("a1", None, sorted(ads[c]["asset_version_id"] for c in ("c1_1", "c1_2"))),
                          ("a2", None, sorted(ads[c]["asset_version_id"] for c in ("c2_1", "c2_2"))),
                          ("a3", None, [ads["c3_1"]["asset_version_id"]])])
        self.assertEqual(quote["estimate_source"], "last_round")

    def test_a_lost_claim_is_not_carried_into_new_claims(self):
        test, _ = self.claims_round({"a1": "20", "a2": "20"}, passed=(*CLAIMS_AB, "c3_1", "c3_2"))
        first = self.ladder(test["id"])["rounds"][0]
        outcome = {g["combination_ids"][0][:2]: g["outcome"] for g in first["groups"]}
        self.assertEqual((first["result"], outcome["c3"]), ("no_conclusion", "lost"))
        quote = self.round_quote(test["id"], kind="new_claims")
        # Every claim was in the first round, so none is new; the best two are still the groups it names.
        self.assertEqual((quote["unavailable_reason"], [s["angle_id"] for s in quote["subjects"]]),
                         ("no_new_claims", ["a1", "a2"]))

    def test_an_ad_of_the_winning_claim_that_may_not_be_exported_is_named(self):  # Review Focus 3
        test, project = self.claims_round({"a1": "20"})
        ads = self.ads(project)
        with tenant_session(self.context) as session:  # c1_2's copy changed since: its image is no longer this ad
            row = session.get(MarketingProjectRecord, project["id"])
            ideas_json = deepcopy(row.ideas_json)
            next(c for c in ideas_json["combinations"] if c["id"] == "c1_2")["headline"] = "Charge on your schedule"
            row.ideas_json = ideas_json
        quote = self.round_quote(test["id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (False, "ads_not_exportable"))
        [refused] = quote["not_exportable"]
        self.assertEqual((refused["asset_version_id"], refused["status"]), (ads["c1_2"]["asset_version_id"], "needs_redo"))
        self.assertIn("ideas_changed", [reason["code"] for reason in refused["reasons"]])
        self.assertEqual([s["asset_version_ids"] for s in quote["subjects"]],
                         [[ads["c1_1"]["asset_version_id"]], [ads["c1_2"]["asset_version_id"]]])

    def test_a_round_over_the_remaining_budget_says_how_much_is_left(self):  # Review Focus 5
        test, _ = self.claims_round({"a1": "20"}, media_budget="500")
        cap = self.ladder(test["id"])["cap"]
        left = Decimal(cap["remaining_budget"])
        self.assertTrue(0 < left < Decimal("500"), cap)
        over = self.round_quote(test["id"], round_budget=str(left + Decimal("0.01")))
        self.assertEqual((over["available"], over["unavailable_reason"], over["cap"], over["round_budget"]),
                         (False, "ladder_budget_short", cap, ad_test_plans.money(left + Decimal("0.01"))))
        exact = self.round_quote(test["id"], round_budget=str(left))
        self.assertEqual((exact["available"], exact["unavailable_reason"], exact["round_budget"]),
                         (True, None, cap["remaining_budget"]))

    def test_rounds_used_up_are_refused_before_the_budget(self):
        test, _ = self.claims_round({"a1": "20"}, max_small_rounds=1)
        quote = self.round_quote(test["id"], round_budget="100000")
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["cap"]["remaining_rounds"]),
                         (False, "ladder_rounds_used_up", 0))

    def test_the_round_must_be_evaluated_and_current(self):
        test, _ = self.started()
        fresh = self.round_quote(test["id"])
        self.assertEqual((fresh["available"], fresh["unavailable_reason"], fresh["subjects"]),
                         (False, "round_not_evaluated", []))
        row = self.deliver(test["id"], {"c1_1": "20", "c1_2": "20"})
        self.assertTrue(self.round_quote(test["id"])["available"])
        self.adds_report(test["id"], row["id"], days(date(2025, 1, 1), 7))  # a report after the evaluation
        self.assertEqual(self.round_quote(test["id"])["unavailable_reason"], "round_not_evaluated")

    def test_an_ended_ladder_has_no_next_round(self):
        test, _ = self.claims_round({"a1": "20"})
        self.close(test["current_round_id"])
        quote = self.round_quote(test["id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (False, "ladder_ended"))

    def test_quoting_writes_nothing(self):
        test, project = self.claims_round({"a1": "20"})
        before = self.written(test["id"], project["id"])
        for kind in ("expressions", "rerun_top_two", "new_claims"):
            self.round_quote(test["id"], kind=kind)
        self.round_quote(test["id"], kind="elements", element="scene")
        self.assertEqual(self.written(test["id"], project["id"]), before)

    def test_a_claim_taken_out_of_the_ideas_is_never_a_new_claim(self):
        test, project = self.claims_round({})
        self.pass_ads(project, "c3_1")
        self.assertTrue(self.round_quote(test["id"], kind="new_claims")["available"])
        # As deleting the claim does (its endpoint waits for the first batch, which these fixtures hold back).
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            ideas_json = deepcopy(row.ideas_json)
            ideas_json["angles"] = [a for a in ideas_json["angles"] if a["id"] != "a3"]
            ideas_json["combinations"] = [c for c in ideas_json["combinations"] if c["angle_id"] != "a3"]
            row.ideas_json = ideas_json
        quote = self.round_quote(test["id"], kind="new_claims")
        # Its passed image is not carried either: only the best two claims are left, as without a new claim.
        self.assertEqual((quote["unavailable_reason"], [s["angle_id"] for s in quote["subjects"]], quote["not_exportable"]),
                         ("no_new_claims", ["a1", "a2"], []))

    def test_each_quote_has_its_own_lists(self):
        test, _ = self.started()
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, test["id"])
            answers = MarketingLadderRoundAnswers(kind="expressions", round_budget=Decimal("200"), duration_days=7)
            first = ladder_rounds.quote(session, self.context, row, answers)
            self.assertEqual(first["unavailable_reason"], "round_not_evaluated")
            first["not_passed"].append("av_changed_by_the_caller")
            first["subjects"].append({})
            second = ladder_rounds.quote(session, self.context, row, answers)
        self.assertEqual((second["not_passed"], second["subjects"], second["not_exportable"]), ([], [], []))

    def test_the_hash_covers_the_test_the_ideas_the_ads_and_the_answers(self):
        test, project = self.claims_round({})
        self.pass_ads(project, "c3_1")
        first = self.round_quote(test["id"], kind="new_claims")
        self.assertTrue(first["available"])
        self.assertEqual(self.round_quote(test["id"], kind="new_claims")["quote_hash"], first["quote_hash"])
        for change in ({"round_budget": "201"}, {"duration_days": 8}, {"start_date": "2025-02-02"},
                       {"kind": "rerun_top_two"}):
            with self.subTest(change=change):
                self.assertNotEqual(self.round_quote(test["id"], **{"kind": "new_claims", **change})["quote_hash"],
                                    first["quote_hash"])
        self.pass_ads(project, "c3_2")  # one more passed image of a new claim
        self.assertNotEqual(self.round_quote(test["id"], kind="new_claims")["quote_hash"], first["quote_hash"])
        self.pass_ads(project, "c3_2", decision="rejected")
        self.assertEqual(self.round_quote(test["id"], kind="new_claims")["quote_hash"], first["quote_hash"])
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, test["id"]).revision += 1
        moved = self.round_quote(test["id"], kind="new_claims")
        self.assertEqual(moved["test_revision"], 2)
        self.assertNotEqual(moved["quote_hash"], first["quote_hash"])


class NextRoundQuoteAccessTests(NextRoundFixtures):
    def quote_status(self, test_id):
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder/round-quote",
                                   params={"kind": "expressions", "round_budget": "200", "duration_days": 7})
        body = response.json()
        return response.status_code, body.get("code"), body.get("detail")

    def test_another_workspace_reads_the_quote_as_a_missing_test(self):
        test, project = self.claims_round({"a1": "20"})
        other = self._make_context()
        self.use(other)
        theirs, missing = self.quote_status(test["id"]), self.quote_status(new_id("mp"))
        self.assertEqual(theirs, missing)
        self.assertEqual(theirs[:2], (404, "marketing_test_not_found"))
        self.use(self.context)
        step_two, _ = self.make_test(source=project["id"], freeze=False)
        self.assertEqual(self.quote_status(step_two)[:2], (404, "marketing_ladder_not_found"))
        self.assertTrue(self.round_quote(test["id"])["available"])

    def test_an_element_is_chosen_for_an_elements_round_only(self):
        # The answers are read before the test: a missing test is enough to see them refused.
        missing = new_id("mp")
        for answers in ({"kind": "elements"}, {"kind": "expressions", "element": "scene"},
                        {"kind": "elements", "element": "colour"}, {"kind": "climb"}, {"duration_days": 6},
                        {"round_budget": "0"}, {"something": "else"}):
            with self.subTest(answers=answers):
                self.round_quote(missing, 422, **answers)
        self.assertEqual(self.round_quote(missing, 404, kind="elements", element="scene")["code"],
                         "marketing_test_not_found")


class StartNextRoundTests(NextRoundFixtures):
    def test_one_command_closes_the_round_and_opens_the_next_in_the_same_test(self):
        test, project = self.claims_round({"a1": "20"})
        first_id = test["current_round_id"]
        self.raise_cap(test["id"], "5000", 4, note="More room for the ways of telling")  # a raise since the first round
        quote = self.round_quote(test["id"])
        self.assertEqual((quote["cap"]["media_budget"], quote["cap"]["max_small_rounds"]), ("5000.00", 4))
        started = self.start_round(test["id"], quote)
        second_id = started["current_round_id"]
        self.assertEqual((started["revision"], [r["id"] for r in started["rounds"]]), (3, [first_id, second_id]))
        self.assertEqual(started, self.ladder(test["id"]))

        first = self.round_read(first_id)  # the round's own read still passes its response model
        note = {"en-US": "Closed to start round 2.", "zh-CN": "开第 2 轮时关上这一轮。"}[self.language(project)]
        self.assertEqual((first["state"], first["close"]["reason"], first["close"]["note"]),
                         ("closed", ladder.NEXT_ROUND, note))
        second = self.round_read(second_id)
        plan, snapshot = second["snapshot"]["plan"], second["snapshot"]
        self.assertEqual((second["ordinal"], second["state"], plan["stage"], snapshot["attribution_window"],
                          snapshot["protocol"]["attribution_lag_days"]),
                         (2, "reviewing", "match_expressions", "1d_click", 2))
        self.assertEqual((Decimal(plan["media_budget"]), plan["rules"]["max_small_rounds"]), (Decimal("5000"), 4))
        self.assertEqual(plan["question"], quote["question"])

        ads = self.ads(project)
        images = sorted(ads[c]["asset_version_id"] for c in ("c1_1", "c1_2"))
        links = self.reuse_links(second_id)
        self.assertEqual(sorted(link.asset_version_id for link in links), images)
        self.assertEqual({(link.source_json["kind"], link.source_json["ideas_project_id"]) for link in links},
                         {(IDEAS, project["id"])})
        self.assertEqual([call.asset_version_id for call in self.paired_calls(second_id)], images)

        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, test["id"])
            self.assertEqual((row.revision, row.state, row.plan_json["stage"]), (3, "plan_confirmed", "match_expressions"))
            revisions = session.execute(select(MarketingRevisionRecord.revision, MarketingRevisionRecord.reason).where(
                MarketingRevisionRecord.workspace_id == self.context.workspace_id,
                MarketingRevisionRecord.project_id == test["id"])).all()
        self.assertEqual(sorted(revisions), [(1, "confirm_plan"), (3, "confirm_plan")])
        [details] = self.audit_details(test["id"], "marketing.ladder_round_started")
        self.assertEqual((details["previous_round_id"], details["round_id"], details["kind"], details["quote_hash"],
                          sorted(details["asset_version_ids"])),
                         (first_id, second_id, "expressions", quote["quote_hash"], images))
        self.assertEqual(self.events(test["id"])[-2:], ["marketing.confirm_plan", "marketing.ladder_round_started"])

        read = self.ladder(test["id"])
        self.assertEqual(([r["ordinal"] for r in read["rounds"]], read["current_round_id"], read["ended"]),
                         ([1, 2], second_id, False))

    def test_the_new_round_gets_its_package_like_the_first(self):
        test, _ = self.claims_round({"a1": "20"})
        self.start_round(test["id"])
        detail = self.client.get(f"/api/v1/marketing/tests/{test['id']}").json()
        self.answer_checks(detail)
        self.package_test(detail)
        [handoff_id] = self.handoff_ids(detail["current_round_id"])
        files = self.exported(handoff_id)
        self.assertIn("create one ad set per group in Meta (2 ad sets)", files["README.txt"].decode())
        with tenant_session(self.context) as session:
            manifest = session.get(MarketingHandoffRecord, handoff_id).manifest_json
        self.assertEqual(manifest["ladder"], {"compares": "expressions", "groups": 2, "metric": "cost_per_add_to_cart",
                                              "attribution_window": "1d_click"})

    def test_the_same_key_replays_the_same_round(self):  # Review Focus 4
        test, _ = self.claims_round({"a1": "20"})
        quote = self.round_quote(test["id"])
        first = self.start_round(test["id"], quote, key="round-key-1")
        again = self.start_round(test["id"], quote, key="round-key-1", revision=1)
        self.assertEqual(again, first)
        self.assertEqual(len(self.ladder(test["id"])["rounds"]), 2)
        self.assertEqual(len(self.paired_calls(first["current_round_id"])), 2)

    def test_another_tab_with_the_old_revision_opens_nothing(self):  # Review Focus 4
        test, project = self.claims_round({"a1": "20"})
        quote = self.round_quote(test["id"])
        started = self.start_round(test["id"], quote)
        before = self.written(test["id"], project["id"])
        stale = self.start_round(test["id"], quote, expect=409, revision=1)
        self.assertEqual(stale["code"], "stale_marketing_revision")
        self.assertEqual(self.written(test["id"], project["id"]), before)
        self.assertEqual(self.ladder(test["id"]), started)

    def test_two_clicks_at_once_open_one_round(self):  # Review Focus 4
        test, _ = self.claims_round({"a1": "20"})
        quote = self.round_quote(test["id"])
        body = {"answers": {"kind": "expressions", "round_budget": "200", "duration_days": 7, "start_date": "2025-02-01"},
                "quote_hash": quote["quote_hash"],
                "asset_version_ids": sorted(i for s in quote["subjects"] for i in s["asset_version_ids"])}
        barrier, results = threading.Barrier(2), []

        def click():
            barrier.wait(timeout=10)
            response = self.client.post(f"/api/v1/marketing/tests/{test['id']}/ladder/rounds", json=body,
                                        headers=self.headers(1))
            results.append((response.status_code, response.json().get("code")))
        threads = [threading.Thread(target=click) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=60)
            self.assertFalse(thread.is_alive(), "a start hung")
        self.assertEqual(sorted(results, key=lambda r: r[0]), [(201, None), (409, "stale_marketing_revision")])
        read = self.ladder(test["id"])
        self.assertEqual(len(read["rounds"]), 2)
        self.assertEqual(len(self.paired_calls(read["current_round_id"])), 2)

    def test_a_changed_quote_is_refused(self):
        test, project = self.claims_round({})
        self.pass_ads(project, "c3_1")
        quote = self.round_quote(test["id"], kind="new_claims")
        self.pass_ads(project, "c3_2")  # one more passed image of a new claim since the page read the quote
        before = self.written(test["id"], project["id"])
        refused = self.start_round(test["id"], quote, expect=409, kind="new_claims")
        self.assertEqual(refused["code"], "ladder_round_quote_changed")
        self.assertEqual(self.written(test["id"], project["id"]), before)
        self.pass_ads(project, "c3_2", decision="rejected")
        self.assertEqual(len(self.start_round(test["id"], quote, kind="new_claims")["rounds"]), 2)

    def test_each_unavailable_reason_refuses_the_start(self):
        test, project = self.claims_round({"a1": "20"}, media_budget="500")
        before = self.written(test["id"], project["id"])
        refused = self.start_round(test["id"], expect=409, kind="new_claims")  # a claim won: its ways of telling come next
        self.assertEqual(refused["code"], "step_not_available")
        self.assertEqual(self.written(test["id"], project["id"]), before)

        cap = self.ladder(test["id"])["cap"]  # Review Focus 5
        over = Decimal(cap["remaining_budget"]) + Decimal("0.01")
        refused = self.start_round(test["id"], expect=409, round_budget=str(over))
        self.assertEqual((refused["code"], refused["params"]),
                         ("ladder_budget_short", {"remaining_budget": cap["remaining_budget"],
                                                  "round_budget": ad_test_plans.money(over)}))
        self.assertEqual(self.written(test["id"], project["id"]), before)

        ads = self.ads(project)  # Review Focus 3
        with tenant_session(self.context) as session:  # c1_2's copy changed since: its image is no longer this ad
            row = session.get(MarketingProjectRecord, project["id"])
            ideas_json = deepcopy(row.ideas_json)
            next(c for c in ideas_json["combinations"] if c["id"] == "c1_2")["headline"] = "Charge on your schedule"
            row.ideas_json = ideas_json
        refused = self.start_round(test["id"], expect=409)
        self.assertEqual((refused["code"], [(ad["asset_version_id"], ad["status"]) for ad in refused["params"]["ads"]]),
                         ("ads_not_exportable", [(ads["c1_2"]["asset_version_id"], "needs_redo")]))
        self.assertEqual(self.written(test["id"], project["id"]), before)

    def test_an_ad_rejected_on_the_shared_review_chain_is_refused(self):
        # An image new to the test: one the first round had would leave its evaluation behind (round_not_evaluated).
        test, project = self.claims_round({})
        self.pass_ads(project, "c3_1")
        rejected = self.ads(project)["c3_1"]["asset_version_id"]
        with tenant_session(self.context) as session:
            create_review(session, self.context, rejected, "rejected", "The charger's port is drawn wrong.",
                          self.context.initiator_id)
        quote = self.round_quote(test["id"], kind="new_claims")
        self.assertTrue(quote["available"])
        before = self.written(test["id"], project["id"])
        refused = self.start_round(test["id"], quote, expect=409, kind="new_claims")
        self.assertEqual((refused["code"], refused["params"]["asset_version_ids"]), ("passed_ad_review_rejected", [rejected]))
        self.assertEqual(self.written(test["id"], project["id"]), before)

    def test_an_elements_round_compares_the_original_with_versions_of_one_element(self):
        test, project = self.claims_round({"a1": "20"})
        self.start_round(test["id"])
        ways = self.round_row(self.ladder(test["id"])["current_round_id"])
        [won] = [g["id"] for g in ways["snapshot"]["plan"]["groups"] if "c1_1" in g["combination_ids"]]
        self.round_result(test["id"], {won: {"adds_to_cart": "20"}})
        second = self.ladder(test["id"])["rounds"][1]
        self.assertEqual((second["result"], [g["id"] for g in second["groups"] if g["outcome"] == "won"]), ("winner", [won]))
        driveway = self.add_version(project, "c1_1", "scene", "driveway")
        garage = self.add_version(project, "c1_1", "scene", "garage")
        self.add_version(project, "c1_1", "person", "a commuter in a raincoat")
        ads = self.ads(project)

        quote = self.round_quote(test["id"], kind="elements", element="scene", start_date="2025-03-01")
        self.assertEqual((quote["available"], quote["compares"], quote["metric"], quote["attribution_window"],
                          quote["min_purchases"], quote["estimate_source"], quote["ordinal"]),
                         (True, "elements", "cpa", "7d_click_1d_view", 20, "target", 3))
        original = [link.asset_version_id for link in self.reuse_links(ways["id"]) if link.combination_id == "c1_1"]
        self.assertEqual(original, [ads["c1_1"]["asset_version_id"]])
        self.assertEqual([(s["combination_ids"], s["asset_version_ids"]) for s in quote["subjects"]],
                         [(["c1_1"], original), ([driveway], [ads[driveway]["asset_version_id"]]),
                          ([garage], [ads[garage]["asset_version_id"]])])

        self.pass_ads(project, "c1_1", decision="rejected")  # the original is rejected after the ways of telling
        refused = self.round_quote(test["id"], kind="elements", element="scene", start_date="2025-03-01")
        self.assertEqual((refused["available"], refused["unavailable_reason"], refused["not_passed"]),
                         (False, "ads_not_passed", original))
        stopped = self.start_round(test["id"], refused, expect=409, kind="elements", element="scene", start_date="2025-03-01")
        self.assertEqual((stopped["code"], stopped["params"]), ("ads_not_passed", {"asset_version_ids": original}))

        self.pass_ads(project, "c1_1")
        third = self.start_round(test["id"], kind="elements", element="scene", start_date="2025-03-01")["rounds"][2]
        frozen = self.round_row(third["id"])["snapshot"]
        self.assertEqual((third["compares"], third["metric"], third["attribution_window"],
                          [g["combination_ids"] for g in frozen["plan"]["groups"]]),
                         ("elements", "cpa", "7d_click_1d_view", [["c1_1"], [driveway], [garage]]))
        self.assertEqual(sorted(link.asset_version_id for link in self.reuse_links(third["id"])),
                         sorted(ads[c]["asset_version_id"] for c in ("c1_1", driveway, garage)))
        # Its package and orders report come as for any round.
        played = self.round_result(test["id"], {frozen["plan"]["groups"][1]["id"]: {"purchases": "5"}})
        self.assertEqual(played["state"], "evaluated")
        self.assertIsNotNone(self.ladder(test["id"])["rounds"][2]["result"])

    def test_the_public_close_does_not_take_next_round(self):
        test, _ = self.started()
        row = self.round_row(test["current_round_id"])
        self.command(row, "close", {"reason": ladder.NEXT_ROUND, "note": "Closed by hand"}, 422)
        after = self.round_row(row["id"])
        self.assertEqual((after["state"], after["revision"], after["close"]), (row["state"], row["revision"], None))


class StartNextRoundAccessTests(NextRoundFixtures):
    def test_another_workspace_starts_nothing_and_a_test_not_a_ladder_is_refused(self):
        test, project = self.claims_round({"a1": "20"})
        quote = self.round_quote(test["id"])
        body = {"answers": {"kind": "expressions", "round_budget": "200", "duration_days": 7},
                "quote_hash": quote["quote_hash"],
                "asset_version_ids": sorted(i for s in quote["subjects"] for i in s["asset_version_ids"])}
        before = self.written(test["id"], project["id"])

        def start(test_id):
            response = self.client.post(f"/api/v1/marketing/tests/{test_id}/ladder/rounds", json=body,
                                        headers=self.headers(1))
            return response.status_code, response.json().get("code"), response.json().get("detail")
        other = self._make_context()
        self.use(other)
        theirs, missing = start(test["id"]), start(new_id("mp"))
        self.assertEqual(theirs, missing)
        self.assertEqual(theirs[:2], (404, "marketing_test_not_found"))
        self.use(self.context)
        self.assertEqual(self.written(test["id"], project["id"]), before)
        step_two, round_id = self.make_test(source=project["id"])
        before = self.written(step_two, project["id"])
        self.assertEqual(start(step_two)[:2], (404, "marketing_ladder_not_found"))
        self.assertEqual(self.written(step_two, project["id"]), before)
        self.assertEqual(self.round_row(round_id)["state"], "reviewing")
        self.assertEqual(len(self.start_round(test["id"], quote)["rounds"]), 2)


class EndLadderTests(NextRoundFixtures):
    def test_ending_without_an_orders_pass_stops_the_test(self):
        test, project = self.claims_round({"a1": "20"})
        round_id, revision = test["current_round_id"], self.revision_of(test["id"])
        ended = self.end_ladder(test["id"])
        self.assertEqual((ended["revision"], ended["ended"], ended["next_steps"], ended["recommended_step"],
                          ended["current_round_id"]), (revision + 1, True, [], None, round_id))
        self.assertEqual(ended, self.ladder(test["id"]))
        row = self.round_read(round_id)
        note = {"en-US": "Stopped here.", "zh-CN": "先到这里。"}[self.language(project)]
        self.assertEqual((row["state"], row["close"]["reason"], row["close"]["note"], row["close"]["evaluation_id"]),
                         ("closed", "user_stopped", note, row["evaluation"]["id"]))
        [details] = self.audit_details(test["id"], "marketing.ladder_ended")
        self.assertEqual((details["round_id"], details["reason"], details["revision"]),
                         (round_id, "user_stopped", revision + 1))
        self.assertEqual(self.events(test["id"])[-1], "marketing.ladder_ended")

    def test_a_group_that_passed_by_orders_ends_as_asset_only(self):
        test, _, row = self.elements_ladder("byok")
        passing = row["snapshot"]["plan"]["groups"][1]["id"]
        self.round_result(test["id"], {passing: {"purchases": "5"}})
        read = self.ladder(test["id"])
        self.assertEqual((read["execution_mode"], read["rounds"][2]["result"], read["standing"]["kind"]),
                         ("byok", "passed", "passed_by_orders"))
        ended = self.end_ladder(test["id"], note="Enough for now")
        closed = self.round_read(row["id"])
        self.assertEqual((closed["state"], closed["close"]["reason"], closed["close"]["note"]),
                         ("closed", "asset_only", "Enough for now"))
        self.assertEqual(closed["evaluation"]["confirmed_combinations"], [])
        # No round of the test is closed as completed: the ladder never claims a combination is reusable.
        self.assertEqual([self.round_read(r["id"])["close"]["reason"] for r in ended["rounds"]],
                         [ladder.NEXT_ROUND, ladder.NEXT_ROUND, "asset_only"])
        self.assertEqual((ended["ended"], ended["standing"]["kind"], [g["id"] for g in ended["standing"]["groups"]]),
                         (True, "passed_by_orders", [passing]))
        [details] = self.audit_details(test["id"], "marketing.ladder_ended")
        self.assertEqual(details["reason"], "asset_only")

    def test_an_earlier_elements_round_counts_too(self):
        test, project, row = self.elements_ladder("byok", max_small_rounds=4)
        self.round_result(test["id"], {row["snapshot"]["plan"]["groups"][1]["id"]: {"purchases": "5"}})
        self.add_version(project, "c1_1", "person", "a commuter in a raincoat", "byok")
        with self.today(date(2025, 3, 20), "byok"):
            again = self.start_round(test["id"], kind="elements", element="person", start_date="2025-04-01")
        self.round_result(test["id"], {})  # every ad buys once a day: no group has the orders to pass
        self.assertEqual([r["result"] for r in self.ladder(test["id"])["rounds"][2:]], ["passed", "none_passed"])
        self.end_ladder(test["id"])
        self.assertEqual(self.round_read(again["current_round_id"])["close"]["reason"], "asset_only")

    def test_a_report_since_the_last_result_counts(self):
        test, _, row = self.elements_ladder("byok")
        passing = row["snapshot"]["plan"]["groups"][1]["id"]
        played = self.round_result(test["id"], {})  # every ad buys once a day: no group passes yet
        self.assertEqual(self.ladder(test["id"])["rounds"][2]["result"], "none_passed")
        # A report confirmed since and not evaluated: the ads of one group bought 5 times a day after all.
        group_of = {e["entry_id"]: e["group_id"] for e in played["handoff"]["entries"]}
        self.orders_report(test["id"], row["id"], days(date(2025, 3, 1), 7),
                           {b["ad_id"]: "5" if group_of[b["entry_id"]] == passing else "1" for b in played["bindings"]})
        with patch.object(workflow, "evaluate", wraps=workflow.evaluate) as evaluating:
            self.end_ladder(test["id"])
        self.assertEqual(evaluating.call_count, 1)  # before the reason is read; the close takes that evaluation
        closed = self.round_read(row["id"])
        self.assertEqual(closed["close"]["reason"], "asset_only")
        self.assertNotEqual(closed["close"]["evaluation_id"], played["evaluation"]["id"])

    def test_an_ad_that_passed_alone_is_not_a_group_that_passed(self):
        test, project, row = self.passed_alone()
        original, garage = row["snapshot"]["plan"]["groups"]
        status = {r["id"]: r["business_status"] for r in row["evaluation"]["results"]}
        self.assertEqual(original["combination_ids"], ["c1_1"])
        self.assertEqual(row["evaluation"]["qualified_asset_version_ids"], self.pictures(project, "c1_1")[:1])
        self.assertEqual((status[f"group:{original['id']}"], status[f"group:{garage['id']}"]),
                         ("does_not_pass", "insufficient"))
        self.end_ladder(test["id"])
        self.assertEqual(self.round_read(row["id"])["close"]["reason"], "user_stopped")
        self.assertEqual(self.ladder(test["id"])["standing"]["kind"], "leading")

    def test_mock_numbers_end_as_user_stopped(self):
        test, _, row = self.elements_ladder()
        self.round_result(test["id"], {row["snapshot"]["plan"]["groups"][1]["id"]: {"purchases": "5"}})
        read = self.ladder(test["id"])
        self.assertEqual((read["execution_mode"], read["rounds"][2]["result"], read["standing"]["kind"]),
                         ("mock", "passed", "passed_by_orders"))
        self.end_ladder(test["id"])
        self.assertEqual(self.round_read(row["id"])["close"]["reason"], "user_stopped")

    def test_ending_before_the_package_stops_the_open_round(self):
        test, _ = self.claims_round({"a1": "20"})
        second_id = self.start_round(test["id"])["current_round_id"]
        self.assertEqual({call.state for call in self.paired_calls(second_id)}, {"queued"})  # no check is back yet
        ended = self.end_ladder(test["id"])
        second = self.round_read(second_id)
        self.assertEqual((second["state"], second["close"]["reason"], second["close"]["evaluation_id"], second["handoff"]),
                         ("closed", "user_stopped", None, None))
        self.assertEqual((ended["current_round_id"], ended["ended"], [r["state"] for r in ended["rounds"]]),
                         (second_id, True, ["closed", "closed"]))
        self.assertEqual(self.round_read(test["current_round_id"])["close"]["reason"], ladder.NEXT_ROUND)

    def test_the_revision_the_key_and_an_ended_ladder(self):
        test, project = self.claims_round({"a1": "20"})
        before = self.written(test["id"], project["id"])
        stale = self.end_ladder(test["id"], expect=409, revision=7)
        self.assertEqual(stale["code"], "stale_marketing_revision")
        self.assertEqual(self.written(test["id"], project["id"]), before)
        key = new_id("key")
        first = self.end_ladder(test["id"], key=key)
        again = self.end_ladder(test["id"], key=key, revision=1)
        self.assertEqual(again, first)
        self.assertEqual((len(self.audit_details(test["id"], "marketing.ladder_ended")), self.revision_of(test["id"])),
                         (1, 2))
        after = self.written(test["id"], project["id"])
        refused = self.end_ladder(test["id"], expect=409)
        self.assertEqual(refused["code"], "ladder_ended")
        self.assertEqual(self.written(test["id"], project["id"]), after)

    def test_asset_only_in_a_ladder_needs_a_group_that_passed(self):
        # The public close of a ladder round: an ad that met the goal on its own is not enough (#320). A plan-first
        # round still reads its single ads (tests.test_marketing_workflow).
        _, _, row = self.passed_alone()
        self.assertEqual(len(row["evaluation"]["qualified_asset_version_ids"]), 1)
        refused = self.command(row, "close", {"reason": "asset_only", "note": "Only these ads"}, 422)
        self.assertEqual(refused["code"], "qualified_asset_required")
        after = self.round_read(row["id"])
        self.assertEqual((after["state"], after["revision"], after["close"]), (row["state"], row["revision"], None))


class EndLadderAccessTests(NextRoundFixtures):
    def end_status(self, test_id):
        response = self.client.post(f"/api/v1/marketing/tests/{test_id}/ladder/end", json={"note": ""},
                                    headers=self.headers(1))
        body = response.json()
        return response.status_code, body.get("code"), body.get("detail")

    def test_another_workspace_ends_nothing_and_a_test_not_a_ladder_is_refused(self):
        test, project = self.claims_round({"a1": "20"})
        before = self.written(test["id"], project["id"])
        other = self._make_context()
        self.use(other)
        theirs, missing = self.end_status(test["id"]), self.end_status(new_id("mp"))
        self.assertEqual(theirs, missing)
        self.assertEqual(theirs[:2], (404, "marketing_test_not_found"))
        self.use(self.context)
        self.assertEqual(self.written(test["id"], project["id"]), before)
        step_two, round_id = self.make_test(source=project["id"])
        before = self.written(step_two, project["id"])
        self.assertEqual(self.end_status(step_two)[:2], (404, "marketing_ladder_not_found"))
        self.assertEqual(self.written(step_two, project["id"]), before)
        self.assertEqual(self.round_row(round_id)["state"], "reviewing")
        self.assertFalse(self.ladder(test["id"])["ended"])


class StaleTabTests(NextRoundFixtures):
    """A tab that showed a round in review sends that round's revision; every new round starts at the same
    revision, so only the round's id tells the next round apart (L5 final review)."""

    def two_rounds(self) -> tuple[dict, dict, dict, dict]:
        """A ladder whose first round was in review on a tab, then played, and whose second round has started: the
        test, the ideas, and the first and second rounds as that tab and the server see them."""
        test, project = self.started()
        first = self.round_row(test["current_round_id"])  # as the tab read it, in review
        plan = first["snapshot"]["plan"]
        self.deliver(test["id"], {c["id"]: "20" for c in plan["combinations"] if c["angle_id"] == "a1"})
        second = self.round_row(self.start_round(test["id"])["current_round_id"])
        self.assertEqual((first["state"], second["revision"]), ("reviewing", first["revision"]))
        return test, project, first, second

    def post(self, test_id, path, body, revision):
        return self.client.post(f"/api/v1/marketing/tests/{test_id}/{path}", json=body, headers=self.headers(revision))

    def test_a_tab_on_an_earlier_round_neither_packages_nor_cancels_the_next(self):
        test, project, first, second = self.two_rounds()
        self.answer_checks(self.client.get(f"/api/v1/marketing/tests/{test['id']}").json())  # round 2 could be packaged
        before = self.written(test["id"], project["id"])
        for path, body in (("package", {"accepted_findings": [], "round_id": first["id"]}),
                           ("cancel", {"note": None, "round_id": first["id"]})):
            with self.subTest(path=path):
                response = self.post(test["id"], path, body, first["revision"])
                self.assertEqual((response.status_code, response.json()["code"]), (409, "stale_round_revision"),
                                 response.text)
                self.assertEqual(self.written(test["id"], project["id"]), before)
        after = self.round_row(second["id"])
        self.assertEqual((after["state"], after["revision"], after["close"], after["handoff"]),
                         ("reviewing", second["revision"], None, None))
        self.assertFalse(self.ladder(test["id"])["ended"])
        self.assertEqual(self.audit_details(test["id"], "marketing.ladder_ended"), [])

    def test_the_current_round_named_is_packaged_as_before(self):
        test, _, _, second = self.two_rounds()
        detail = self.client.get(f"/api/v1/marketing/tests/{test['id']}").json()
        self.answer_checks(detail)
        response = self.post(test["id"], "package", {"accepted_findings": [], "round_id": second["id"]}, second["revision"])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((response.json()["round_id"], self.handoff_ids(second["id"])),
                         (second["id"], [response.json()["handoff_id"]]))

    def test_cancelling_a_ladder_round_before_its_package_ends_the_ladder(self):
        test, _, first, second = self.two_rounds()
        revision = self.revision_of(test["id"])
        response = self.post(test["id"], "cancel", {"note": None, "round_id": second["id"]}, second["revision"])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((self.revision_of(test["id"]), response.headers["etag"]), (revision + 1, f'"{revision + 1}"'))
        closed = self.round_read(second["id"])
        self.assertEqual((closed["state"], closed["close"]["reason"]), ("closed", "user_stopped"))
        read = self.ladder(test["id"])
        self.assertEqual((read["ended"], read["current_round_id"], read["revision"], read["next_steps"]),
                         (True, second["id"], revision + 1, []))
        [details] = self.audit_details(test["id"], "marketing.ladder_ended")
        self.assertEqual(details, {"round_id": second["id"], "reason": "user_stopped", "evaluation_id": None,
                                   "revision": revision + 1})
        self.assertEqual(sorted(self.events(test["id"])[-2:]), ["marketing.ladder_ended", "marketing.test_cancelled"])
        self.assertEqual(self.round_read(first["id"])["close"]["reason"], ladder.NEXT_ROUND)

    def test_a_step_two_test_is_cancelled_as_before(self):
        _, project = self.started()
        for named in (False, True):
            with self.subTest(named=named):
                step_two, round_id = self.make_test(source=project["id"])
                revision = self.round_row(round_id)["revision"]
                body = {"note": None, **({"round_id": round_id} if named else {})}
                response = self.post(step_two, "cancel", body, revision)
                self.assertEqual((response.status_code, response.headers["etag"]), (200, '"1"'), response.text)
                self.assertEqual(self.revision_of(step_two), 1)
                self.assertEqual(self.round_row(round_id)["close"]["reason"], "user_stopped")
                events = self.events(step_two)
                self.assertEqual((events[-1], "marketing.ladder_ended" in events), ("marketing.test_cancelled", False))


class AddBackClaimTests(NextRoundFixtures):
    """Design §5.5: a claim that lost is not carried into new claims, and the user may add it back."""

    def lost_a3(self) -> tuple[dict, dict]:
        """A ladder of three claims whose first round a3 lost: a1 and a2 are its best two."""
        test, project = self.claims_round({"a1": "20", "a2": "20"}, passed=(*CLAIMS_AB, "c3_1", "c3_2"))
        outcome = {g["combination_ids"][0][:2]: g["outcome"] for g in self.ladder(test["id"])["rounds"][0]["groups"]}
        self.assertEqual(outcome["c3"], "lost")
        return test, project

    def test_a_lost_claim_added_back_is_a_group_and_changes_the_hash(self):
        test, project = self.lost_a3()
        without = self.round_quote(test["id"], kind="new_claims")
        self.assertEqual((without["unavailable_reason"], [s["angle_id"] for s in without["subjects"]]),
                         ("no_new_claims", ["a1", "a2"]))
        # Only a claim added back, no claim the test never had: the round may start.
        quote, ads = self.round_quote(test["id"], kind="new_claims", claim_ids=["a3"]), self.ads(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        self.assertEqual([(s["angle_id"], sorted(s["asset_version_ids"])) for s in quote["subjects"]],
                         [(claim, sorted(ads[c]["asset_version_id"] for c in (f"c{n}_1", f"c{n}_2")))
                          for n, claim in ((1, "a1"), (2, "a2"), (3, "a3"))])
        self.assertNotEqual(quote["quote_hash"], without["quote_hash"])
        # The order the claims are named in is not part of the quote.
        both = self.round_quote(test["id"], kind="new_claims", claim_ids=["a3", "a1"])
        self.assertEqual(self.round_quote(test["id"], kind="new_claims", claim_ids=["a1", "a3"])["quote_hash"],
                         both["quote_hash"])
        started = self.start_round(test["id"], quote, kind="new_claims", claim_ids=["a3"])
        second = self.round_row(started["current_round_id"])["snapshot"]["plan"]
        self.assertEqual((second["stage"], len(second["groups"])), ("screen_angles", 3))
        [details] = self.audit_details(test["id"], "marketing.ladder_round_started")
        self.assertEqual(details["claim_ids"], ["a3"])

    def test_only_a_claim_compared_before_with_passed_ads_comes_back(self):
        test, project = self.claims_round({})
        self.pass_ads(project, "c3_1")  # a3 is new to the test: it comes without being named
        for named, refused in ((["a3"], ["a3"]), (["a1", "a9"], ["a9"]), (["a9", "a3", "a9"], ["a3", "a9"])):
            with self.subTest(named=named):
                found = self.round_quote(test["id"], 409, kind="new_claims", claim_ids=named)
                self.assertEqual((found["code"], found["params"]), ("ladder_claim_not_retestable", {"claim_ids": refused}))
        quote = self.round_quote(test["id"], kind="new_claims")
        before = self.written(test["id"], project["id"])
        stopped = self.start_round(test["id"], quote, expect=409, kind="new_claims", claim_ids=["a3"])
        self.assertEqual(stopped["code"], "ladder_claim_not_retestable")
        self.assertEqual(self.written(test["id"], project["id"]), before)

    def test_a_lost_claim_without_passed_ads_does_not_come_back(self):
        test, project = self.lost_a3()
        self.pass_ads(project, "c3_1", "c3_2", decision="rejected")
        found = self.round_quote(test["id"], 409, kind="new_claims", claim_ids=["a3"])
        self.assertEqual((found["code"], found["params"]), ("ladder_claim_not_retestable", {"claim_ids": ["a3"]}))

    def test_claims_are_added_back_to_new_claims_only(self):
        test, _ = self.claims_round({})
        for answers in ({"kind": "rerun_top_two"}, {"kind": "elements", "element": "scene"}):
            with self.subTest(answers=answers):
                refused = self.round_quote(test["id"], 422, claim_ids=["a1"], **answers)
                self.assertIn("ladder_claim_ids_invalid", [e["code"] for e in refused["field_errors"]])


class MoneyAndRerunTests(NextRoundFixtures):
    def test_a_byok_next_round_reserves_each_check_and_an_end_before_its_package_releases_them(self):
        test, _ = self.claims_round({"a1": "20"}, mode="byok")
        quote = self.round_quote(test["id"])
        with self.today(date(2025, 1, 20), "byok"):
            second_id = self.start_round(test["id"], quote)["current_round_id"]
        calls = self.paired_calls(second_id)

        def reservations():
            with tenant_session(self.context) as session:
                return [session.scalars(select(SpendReservationRecord).where(
                    SpendReservationRecord.workspace_id == self.context.workspace_id,
                    SpendReservationRecord.job_id == call.job_id)).all() for call in calls]
        self.assertEqual((len(calls), quote["checks"]["quantity"], quote["execution_mode"]), (2, 2, "byok"))
        held = reservations()
        self.assertEqual([[(r.state, r.execution_mode) for r in found] for found in held], [[("reserved", "byok")]] * 2)
        self.assertEqual(sum(found[0].maximum_budget_amount for found in held), Decimal(quote["checks"]["maximum_cost"]))
        self.end_ladder(test["id"])
        # No check was sent: the Worker refuses a round no longer in review, and its reservation is released.
        self.drain(job_types=("marketing.ai_qc",))
        self.assertEqual({(c.state, c.error_code) for c in self.paired_calls(second_id)}, {("failed", "qc_admission_changed")})
        self.assertEqual([[r.state for r in found] for found in reservations()], [["released"]] * 2)

    def test_the_best_two_run_again_and_get_their_package(self):
        test, _ = self.claims_round({})
        first = self.ladder(test["id"])["rounds"][0]
        quote = self.round_quote(test["id"], kind="rerun_top_two")
        self.assertEqual((quote["available"], quote["compares"]), (True, "claims"))
        started = self.start_round(test["id"], quote, kind="rerun_top_two")
        second = self.round_row(started["current_round_id"])
        plan = second["snapshot"]["plan"]
        self.assertEqual((plan["stage"], [g["name"] for g in plan["groups"]], [g["combination_ids"] for g in plan["groups"]]),
                         ("screen_angles", [g["label"] for g in first["groups"]],
                          [g["combination_ids"] for g in first["groups"]]))
        images = sorted(a["asset_version_id"] for g in first["groups"] for a in g["ads"])
        self.assertEqual(sorted(link.asset_version_id for link in self.reuse_links(second["id"])), images)
        self.assertEqual(sorted(call.asset_version_id for call in self.paired_calls(second["id"])), images)
        detail = self.client.get(f"/api/v1/marketing/tests/{test['id']}").json()
        self.answer_checks(detail)
        self.package_test(detail)
        self.assertEqual(self.round_row(second["id"])["state"], "handoff")


def kept(asset_version_id, combination_id):
    angles = {"c1": ("a1", "e1"), "c1s1": ("a1", "e1"), "c1s2": ("a1", "e1"), "c1h1": ("a1", "e1"),
              "c1h2": ("a1", "e1"), "c2": ("a1", "e2"), "c3": ("a2", "e3")}
    angle, expression = angles[combination_id]
    return ad_test_plans.KeptAd(asset_version_id=asset_version_id, combination_id=combination_id, angle_id=angle,
                                expression_id=expression, intent_hash=asset_version_id.ljust(64, "0"),
                                execution_mode="mock")


class OriginalsOnlyTests(NextRoundFixtures):
    """Claims and ways-of-telling rounds carry each way of telling's original only (#334): a version (a later
    combination of the same claim and way of telling, design §5.7) waits for an elements round, so a passed version
    neither adds pictures to its way's group nor makes a claim new."""

    def test_a_claims_round_leaves_a_passed_version_out(self):
        project = self.exportable()
        self.pass_ads(project, *CLAIMS_AB)
        version = self.add_version(project, "c1_1", "scene", "driveway")
        quote, ads = self.ladder_quote(project), self.ads(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        self.assertEqual([(s["angle_id"], s["combination_ids"], s["asset_version_ids"]) for s in quote["subjects"]],
                         [(angle, list(cids), [ads[c]["asset_version_id"] for c in cids])
                          for angle, cids in (("a1", ("c1_1", "c1_2")), ("a2", ("c2_1", "c2_2")))])
        self.assertEqual(quote["checks"]["quantity"], 4)
        test = self.start_ladder(project, quote)
        frozen = self.round_row(test["current_round_id"])["snapshot"]["plan"]
        self.assertEqual(sorted(c["id"] for c in frozen["combinations"]), sorted(CLAIMS_AB))
        self.assertNotIn(version, [cid for g in frozen["groups"] for cid in g["combination_ids"]])

    def test_a_ways_of_telling_round_carries_each_way_s_original_only(self):
        test, project = self.claims_round({"a1": "20"})
        self.add_version(project, "c1_1", "scene", "driveway")
        quote, ads = self.round_quote(test["id"]), self.ads(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        self.assertEqual([(s["combination_ids"], s["asset_version_ids"]) for s in quote["subjects"]],
                         [([c], [ads[c]["asset_version_id"]]) for c in ("c1_1", "c1_2")])
        self.assertEqual(quote["checks"]["quantity"], 2)
        started = self.start_round(test["id"], quote)
        frozen = self.round_row(started["current_round_id"])["snapshot"]["plan"]
        self.assertEqual(sorted(c["id"] for c in frozen["combinations"]), ["c1_1", "c1_2"])

    def test_new_claims_count_and_carry_originals_only(self):
        test, project = self.claims_round({})
        self.add_version(project, "c3_1", "scene", "garage")  # c3_1 itself is not passed: claim a3 is not new
        self.assertEqual(self.round_quote(test["id"], kind="new_claims")["unavailable_reason"], "no_new_claims")
        self.pass_ads(project, "c3_1")
        quote, ads = self.round_quote(test["id"], kind="new_claims"), self.ads(project)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        self.assertEqual([(s["angle_id"], s["combination_ids"]) for s in quote["subjects"]],
                         [("a1", ["c1_1", "c1_2"]), ("a2", ["c2_1", "c2_2"]), ("a3", ["c3_1"])])
        self.assertEqual(quote["subjects"][2]["asset_version_ids"], [ads["c3_1"]["asset_version_id"]])


class ElementGroupingTests(unittest.TestCase):
    """An elements round's groups, without a second round (its quote through the endpoint comes with #320's start)."""

    def test_the_original_is_the_frozen_images_and_each_version_one_combination_of_the_element(self):
        doc = Ideas.model_validate(ladder_row().ideas_json)
        original = [kept("av_o1", "c1"), kept("av_o2", "c1")]
        passed = [*original, kept("av_o3", "c1"), kept("av_s1", "c1s1"), kept("av_s1b", "c1s1"), kept("av_s2", "c1s2"),
                  kept("av_h1", "c1h1"), kept("av_e2", "c2"), kept("av_a2", "c3")]
        scene = ladder_rounds.element_items(doc, original, passed, "scene")
        self.assertEqual([(i["title"], i["angle_id"], i["expression_id"], i["combination_ids"], i["asset_version_ids"])
                          for i in scene],
                         [("Original", "a1", "e1", ["c1"], ["av_o1", "av_o2"]),
                          ("Scene (background): driveway", "a1", "e1", ["c1s1"], ["av_s1", "av_s1b"]),
                          ("Scene (background): garage", "a1", "e1", ["c1s2"], ["av_s2"])])
        headline = ladder_rounds.element_items(doc, original, passed, "headline")
        self.assertEqual([(i["title"], i["combination_ids"]) for i in headline],
                         [("Original", ["c1"]), ("Headline: Charge on the go", ["c1h1"])])
        self.assertEqual([i["title"] for i in ladder_rounds.element_items(doc, original, passed, "person")], ["Original"])

    def test_without_an_original_still_in_the_ideas_there_are_no_groups(self):
        row = ladder_row()
        row.ideas_json["combinations"] = [c for c in row.ideas_json["combinations"] if c["id"] != "c1"]
        doc = Ideas.model_validate(row.ideas_json)
        self.assertEqual(ladder_rounds.element_items(doc, [kept("av_o1", "c1")], [kept("av_s1", "c1s1")], "scene"), [])


class NextRoundAnswersTests(unittest.TestCase):
    def test_an_elements_round_names_its_element_and_no_other_round_does(self):
        base = {"round_budget": "200", "duration_days": 7}
        self.assertEqual(MarketingLadderRoundAnswers(kind="elements", element="person", **base).element, "person")
        self.assertIsNone(MarketingLadderRoundAnswers(kind="rerun_top_two", **base).element)
        for answers in ({"kind": "elements"}, {"kind": "new_claims", "element": "headline"}):
            with self.subTest(answers=answers), self.assertRaises(ValueError):
                MarketingLadderRoundAnswers(**answers, **base)

    def test_claim_ids_are_answered_for_new_claims_only(self):
        base = {"round_budget": "200", "duration_days": 7}
        self.assertEqual(MarketingLadderRoundAnswers(kind="new_claims", claim_ids=["a3"], **base).claim_ids, ["a3"])
        self.assertEqual(MarketingLadderRoundAnswers(kind="expressions", **base).claim_ids, [])
        for kind, extra in (("expressions", {}), ("rerun_top_two", {}), ("elements", {"element": "scene"})):
            with self.subTest(kind=kind), self.assertRaises(ValueError) as caught:
                MarketingLadderRoundAnswers(kind=kind, claim_ids=["a3"], **extra, **base)
            self.assertEqual(caught.exception.errors()[0]["type"], "ladder_claim_ids_invalid")
        with self.assertRaises(ValueError):
            MarketingLadderRoundAnswers(kind="new_claims", claim_ids=[f"a{n}" for n in range(13)], **base)

    def test_the_quote_names_each_reason_the_contract_has_in_its_order(self):
        [reasons] = [arg for arg in get_args(MarketingLadderRoundQuote.model_fields["unavailable_reason"].annotation)
                     if arg is not type(None)]
        self.assertEqual(get_args(reasons), ladder_rounds.UNAVAILABLE)

    def test_each_reason_a_quote_gives_refuses_a_start_with_the_same_code(self):
        for reason in ladder_rounds.UNAVAILABLE:
            quoted = {"unavailable_reason": reason, "not_exportable": [], "not_passed": ["av_1"], "plan_error": "x",
                      "checks": {"unavailable_reason": "y"}, "round_budget": "2.00",
                      "cap": {"remaining_budget": "1.00", "remaining_rounds": 0, "max_small_rounds": 3}}
            with self.subTest(reason=reason), self.assertRaises(MarketingError) as caught:
                ladder_rounds.refuse(quoted)
            self.assertEqual((caught.exception.code, caught.exception.status), (reason, 409))
