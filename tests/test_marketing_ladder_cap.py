"""A ladder test's cap: the first round's plan until the user raises it, then the latest raise (#320)."""
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AuditEventRecord, new_id, utcnow
from app.marketing import workflow
from app.marketing.models import MarketingProjectRecord, MarketingTestCapChangeRecord
from app.marketing.service import MarketingError
from app.marketing.workflow_contracts import EvaluationProtocol, FreezeRound
from app.marketing.workflow_models import MarketingRoundRecord
from tests.test_marketing_ladder_read import LadderReadFixtures
from tests.test_marketing_ladder_rounds import NextRoundFixtures


class LadderLimitTests(LadderReadFixtures):
    def raise_cap(self, test_id, before: tuple[str, int], after: tuple[str, int]):
        with tenant_session(self.context) as session:
            session.add(MarketingTestCapChangeRecord(
                id=new_id("mcap"), workspace_id=self.context.workspace_id, project_id=test_id,
                from_media_budget=Decimal(before[0]), media_budget=Decimal(after[0]),
                from_max_small_rounds=before[1], max_small_rounds=after[1], note="", actor_id="user-1"))

    def freeze_second_round(self, test_id, small_round_budget="400.00"):
        """Closes the test's first round, confirms a plan whose next round costs ``small_round_budget`` and freezes it."""
        with tenant_session(self.context) as session:
            project = session.get(MarketingProjectRecord, test_id)
            first = session.scalars(select(MarketingRoundRecord).where(
                MarketingRoundRecord.workspace_id == self.context.workspace_id,
                MarketingRoundRecord.project_id == test_id)).one()
            first.state, first.close_json = "closed", {"reason": "user_stopped", "note": ""}
            project.plan_json = {**first.snapshot_json["plan"], "small_round_budget": small_round_budget}
            project.state, project.revision = "plan_confirmed", project.revision + 1
            session.flush()
            start = first.end_date + timedelta(days=1)
            return workflow.freeze(session, self.context, project, project.revision, FreezeRound(
                start_date=start, end_date=start + timedelta(days=first.snapshot_json["plan"]["duration_days"] - 1),
                account_timezone=first.timezone, execution_mode=first.execution_mode, protocol=EvaluationProtocol(),
                attribution_window=first.snapshot_json["attribution_window"])).ordinal

    def test_without_a_change_the_cap_is_the_first_rounds_plan(self):
        test_id, _ = self.evaluated_ladder({})
        cap = self.ladder(test_id)["cap"]
        self.assertEqual((cap["media_budget"], cap["max_small_rounds"]), ("300.00", 3))

    def test_the_latest_change_is_the_cap(self):
        test_id, _ = self.evaluated_ladder({})
        self.raise_cap(test_id, ("300.00", 3), ("500.00", 4))
        self.raise_cap(test_id, ("500.00", 4), ("800.00", 4))
        cap = self.ladder(test_id)["cap"]
        self.assertEqual((cap["media_budget"], cap["max_small_rounds"], cap["remaining_rounds"]), ("800.00", 4, 3))

    def test_two_raises_in_the_same_instant_read_as_the_higher(self):
        test_id, _ = self.evaluated_ladder({})
        now = utcnow()
        with tenant_session(self.context) as session:  # the later raise has the lower id
            for change_id, before, after in ((new_id("mcap_z"), ("300.00", 3), ("500.00", 4)),
                                             (new_id("mcap_a"), ("500.00", 4), ("800.00", 5))):
                session.add(MarketingTestCapChangeRecord(
                    id=change_id, workspace_id=self.context.workspace_id, project_id=test_id,
                    from_media_budget=Decimal(before[0]), media_budget=Decimal(after[0]),
                    from_max_small_rounds=before[1], max_small_rounds=after[1], note="", actor_id="user-1",
                    created_at=now))
        cap = self.ladder(test_id)["cap"]
        self.assertEqual((cap["media_budget"], cap["max_small_rounds"]), ("800.00", 5))

    def test_freezing_a_ladder_round_reads_the_latest_cap(self):
        test_id, _ = self.adds_round()
        self.make_ladder(test_id)
        with self.assertRaises(MarketingError) as refused:
            self.freeze_second_round(test_id)
        self.assertEqual(refused.exception.code, "big_round_budget")
        self.raise_cap(test_id, ("300.00", 3), ("500.00", 3))
        self.assertEqual(self.freeze_second_round(test_id), 2)

    def test_a_test_that_is_not_a_ladder_ignores_cap_changes(self):
        test_id, _ = self.adds_round()
        self.raise_cap(test_id, ("300.00", 3), ("500.00", 3))
        with self.assertRaises(MarketingError) as refused:
            self.freeze_second_round(test_id)
        self.assertEqual(refused.exception.code, "big_round_budget")


class CapRecordTests(LadderReadFixtures):
    def test_a_row_that_does_not_raise_the_cap_is_refused_by_the_table(self):
        test_id, _ = self.evaluated_ladder({})
        for before, after in ((("300.00", 3), ("300.00", 3)), (("300.00", 3), ("200.00", 4)),
                              (("300.00", 3), ("400.00", 2))):
            with self.subTest(after=after), self.assertRaises(IntegrityError):
                with tenant_session(self.context) as session:
                    session.add(MarketingTestCapChangeRecord(
                        id=new_id("mcap"), workspace_id=self.context.workspace_id, project_id=test_id,
                        from_media_budget=Decimal(before[0]), media_budget=Decimal(after[0]),
                        from_max_small_rounds=before[1], max_small_rounds=after[1], note="", actor_id="user-1"))
                    session.flush()

    def test_a_raise_of_the_rounds_only_is_read_as_the_cap(self):
        test_id, _ = self.evaluated_ladder({})
        LadderLimitTests.raise_cap(self, test_id, ("300.00", 3), ("300.00", 5))
        cap = self.ladder(test_id)["cap"]
        self.assertEqual((cap["media_budget"], cap["max_small_rounds"], cap["remaining_rounds"]), ("300.00", 5, 4))


class RaiseCapTests(NextRoundFixtures):
    def records(self, test_id) -> list:
        with tenant_session(self.context) as session:
            rows = session.scalars(select(MarketingTestCapChangeRecord).where(
                MarketingTestCapChangeRecord.workspace_id == self.context.workspace_id,
                MarketingTestCapChangeRecord.project_id == test_id)
                .order_by(MarketingTestCapChangeRecord.created_at, MarketingTestCapChangeRecord.id)).all()
            return [(r.from_media_budget, r.media_budget, r.from_max_small_rounds, r.max_small_rounds, r.actor_id, r.note)
                    for r in rows]

    def events(self, test_id) -> list[dict]:
        with tenant_session(self.context) as session:
            return session.scalars(select(AuditEventRecord.details_json).where(
                AuditEventRecord.workspace_id == self.context.workspace_id, AuditEventRecord.resource_id == test_id,
                AuditEventRecord.event_type == "marketing.ladder_cap_raised").order_by(AuditEventRecord.created_at)).all()

    def snapshots(self, test_id) -> list:
        with tenant_session(self.context) as session:
            return [r.snapshot_json for r in session.scalars(select(MarketingRoundRecord).where(
                MarketingRoundRecord.workspace_id == self.context.workspace_id,
                MarketingRoundRecord.project_id == test_id).order_by(MarketingRoundRecord.ordinal)).all()]

    def test_raising_the_cap_lets_the_next_round_start(self):  # Review Focus 5
        test, _ = self.claims_round({"a1": "20"}, media_budget="500")
        cap = self.ladder(test["id"])["cap"]
        over = Decimal(cap["remaining_budget"]) + Decimal("0.01")
        short = self.round_quote(test["id"], round_budget=str(over))
        self.assertEqual((short["available"], short["unavailable_reason"]), (False, "ladder_budget_short"))
        first = self.snapshots(test["id"])
        revision = self.revision_of(test["id"])

        raised = self.raise_cap(test["id"], "1000", cap["max_small_rounds"])
        self.assertEqual((raised["media_budget"], raised["remaining_budget"], raised["spent"]),
                         ("1000.00", str(Decimal(cap["remaining_budget"]) + Decimal("500")) , cap["spent"]))
        self.assertEqual(self.revision_of(test["id"]), revision + 1)
        self.assertEqual(raised, self.ladder(test["id"])["cap"])

        quote = self.round_quote(test["id"], round_budget=str(over))
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        started = self.start_round(test["id"], quote, round_budget=str(over))
        self.assertEqual(len(started["rounds"]), 2)
        second = self.round_row(started["current_round_id"])["snapshot"]["plan"]
        self.assertEqual(Decimal(second["media_budget"]), Decimal("1000"))
        self.assertEqual(self.snapshots(test["id"])[0], first[0])

    def test_each_raise_is_recorded(self):
        test, _ = self.claims_round({"a1": "20"})
        before = self.ladder(test["id"])["cap"]
        self.raise_cap(test["id"], "4000", before["max_small_rounds"], note="More money")
        self.raise_cap(test["id"], "4000", before["max_small_rounds"] + 2)
        actor = self.context.initiator_id
        self.assertEqual(self.records(test["id"]),
                         [(Decimal(before["media_budget"]), Decimal("4000"), before["max_small_rounds"],
                           before["max_small_rounds"], actor, "More money"),
                          (Decimal("4000"), Decimal("4000"), before["max_small_rounds"],
                           before["max_small_rounds"] + 2, actor, "")])
        first, second = self.events(test["id"])
        self.assertEqual((first["from_media_budget"], first["media_budget"], first["from_max_small_rounds"],
                          first["max_small_rounds"]),
                         (before["media_budget"], "4000.00", before["max_small_rounds"], before["max_small_rounds"]))
        self.assertEqual((second["from_media_budget"], second["max_small_rounds"]),
                         ("4000.00", before["max_small_rounds"] + 2))

    def test_more_rounds_lift_rounds_used_up(self):
        test, _ = self.claims_round({"a1": "20"}, max_small_rounds=1)
        self.assertEqual(self.round_quote(test["id"])["unavailable_reason"], "ladder_rounds_used_up")
        cap = self.raise_cap(test["id"], self.ladder(test["id"])["cap"]["media_budget"], 2)
        self.assertEqual((cap["max_small_rounds"], cap["remaining_rounds"]), (2, 1))
        self.assertTrue(self.round_quote(test["id"])["available"])

    def test_a_cap_may_only_go_up_and_not_below_the_spend(self):
        test, _ = self.claims_round({"a1": "20"})
        cap = self.ladder(test["id"])["cap"]
        budget, rounds = Decimal(cap["media_budget"]), cap["max_small_rounds"]
        for sent, code in (((budget - 1, rounds), "cap_lowered"), ((budget, rounds - 1), "cap_lowered"),
                           ((budget + 100, rounds - 1), "cap_lowered"), ((budget, rounds), "cap_not_raised")):
            with self.subTest(sent=sent):
                self.assertEqual(self.raise_cap(test["id"], *sent, expect=409)["code"], code)
        self.assertEqual((self.records(test["id"]), self.revision_of(test["id"])), ([], 1))

    def test_a_budget_under_the_spend_is_refused(self):
        tight, _ = self.claims_round({"a1": "20"}, media_budget="400", round_budget="400", duration_days=14)
        first_budget = Decimal(self.round_row(tight["current_round_id"])["snapshot"]["plan"]["media_budget"])
        spent = Decimal(self.ladder(tight["id"])["cap"]["spent"])
        self.assertGreater(spent, first_budget)
        between = ((first_budget + spent) / 2).quantize(Decimal("0.01"))
        self.assertTrue(first_budget < between < spent)
        refused = self.raise_cap(tight["id"], between, 5, expect=409)
        self.assertEqual((refused["code"], refused["params"]["spent"]), ("cap_below_spent", cap_money(spent)))
        self.assertEqual(self.records(tight["id"]), [])
        # More rounds alone are not a total budget under the spend: the budget stays as it was.
        raised = self.raise_cap(tight["id"], first_budget, 5)
        self.assertEqual((Decimal(raised["media_budget"]), raised["max_small_rounds"], raised["spent"]),
                         (first_budget, 5, cap_money(spent)))
        self.assertEqual([(budget, rounds) for _, budget, _, rounds, _, _ in self.records(tight["id"])],
                         [(first_budget, 5)])

    def test_the_revision_and_the_key(self):
        test, _ = self.claims_round({"a1": "20"})
        cap = self.ladder(test["id"])["cap"]
        stale = self.raise_cap(test["id"], "4000", cap["max_small_rounds"], expect=409, revision=7)
        self.assertEqual(stale["code"], "stale_marketing_revision")
        key = new_id("key")
        first = self.raise_cap(test["id"], "4000", cap["max_small_rounds"], key=key)
        again = self.raise_cap(test["id"], "4000", cap["max_small_rounds"], key=key, revision=1)
        self.assertEqual(first, again)
        self.assertEqual(len(self.records(test["id"])), 1)
        self.assertEqual(self.revision_of(test["id"]), 2)

    def test_an_ended_ladder_cannot_be_raised(self):
        test, _ = self.claims_round({"a1": "20"})
        self.close(test["current_round_id"])
        refused = self.raise_cap(test["id"], "4000", 5, expect=409)
        self.assertEqual(refused["code"], "ladder_ended")
        self.assertEqual(self.records(test["id"]), [])


def cap_money(value) -> str:
    return f"{value:.2f}"


class RaiseCapAccessTests(NextRoundFixtures):
    def raise_status(self, test_id):
        response = self.client.post(f"/api/v1/marketing/tests/{test_id}/cap",
                                    json={"media_budget": "9000", "max_small_rounds": 9}, headers=self.headers(1))
        body = response.json()
        return response.status_code, body.get("code"), body.get("detail")

    def test_another_workspace_raises_nothing_and_a_test_not_a_ladder_is_refused(self):
        test, project = self.claims_round({"a1": "20"})
        before = self.written(test["id"], project["id"])
        other = self._make_context()
        self.use(other)
        theirs, missing = self.raise_status(test["id"]), self.raise_status(new_id("mp"))
        self.assertEqual(theirs, missing)
        self.assertEqual(theirs[:2], (404, "marketing_test_not_found"))
        self.use(self.context)
        self.assertEqual(self.written(test["id"], project["id"]), before)
        step_two, _ = self.make_test(source=project["id"], freeze=False)
        self.assertEqual(self.raise_status(step_two)[:2], (404, "marketing_ladder_not_found"))
        with tenant_session(self.context) as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(MarketingTestCapChangeRecord).where(
                MarketingTestCapChangeRecord.project_id.in_([test["id"], step_two]))), 0)
