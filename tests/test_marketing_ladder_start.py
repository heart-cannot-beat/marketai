"""Ladder tests through the interfaces (#318): the result of a ladder round."""
import json
from datetime import date
from decimal import Decimal

from app.adapters.persistence.database import tenant_session
from app.marketing import ladder
from app.marketing.models import MarketingProjectRecord
from tests.test_marketing_adds_to_cart import AddsToCartRoundFixtures
from tests.test_marketing_test_schedule import days


class LadderResultTests(AddsToCartRoundFixtures):
    def make_ladder(self, test_id):
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, test_id).ladder_json = {
                "version": 1, "adds_to_cart_tracked": True, "target_cost": "30.00",
                "estimate": ladder.estimate(2, Decimal("30"), 7, adds_to_cart_tracked=True)}

    def test_an_adds_round_of_a_ladder_lists_no_goal_and_no_orders_left(self):
        test_id, row = self.adds_round()  # threshold 7.5: without the guard every group "meets the goal"
        self.make_ladder(test_id)
        self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
        self.evaluate(row["id"])
        result = self.result(test_id, row["id"])
        self.assertIsNotNone(result["evaluation_id"])
        self.assertEqual((result["comparisons"], result["min_purchases"]), ([], 20))
        self.assertNotIn("meets_goal", json.dumps(result))
        self.assertNotIn("remaining_purchases", json.dumps(result))

    def test_an_orders_round_reads_the_same_with_or_without_ladder_json(self):
        test_id, row = self.bound_test()
        self.upload(row["id"], days(date(2025, 1, 1), 7), purchases=10)
        self.evaluate(row["id"])
        before = self.result(test_id, row["id"])
        self.assertTrue(before["comparisons"])
        self.make_ladder(test_id)
        self.assertEqual(self.result(test_id, row["id"]), before)
