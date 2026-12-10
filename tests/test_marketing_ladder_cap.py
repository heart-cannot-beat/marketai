"""A ladder test's cap: the first round's plan until the user raises it, then the latest raise (#320)."""
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import new_id
from app.marketing import workflow
from app.marketing.models import MarketingProjectRecord, MarketingTestCapChangeRecord
from app.marketing.service import MarketingError
from app.marketing.workflow_contracts import EvaluationProtocol, FreezeRound
from app.marketing.workflow_models import MarketingRoundRecord
from tests.test_marketing_ladder_read import LadderReadFixtures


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
