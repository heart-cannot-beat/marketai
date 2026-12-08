import unittest
from datetime import date
from types import SimpleNamespace

from app.marketing import metrics
from app.marketing.service import digest  # sha256 of sorted-key JSON, as used for the digests below

ATC = metrics.META_EXPORT["adds_to_cart"]
SETTING = metrics.META_EXPORT["attribution_column"]
ONE_DAY = metrics.META_EXPORT["attribution_values"]["1d_click"][0]
SEVEN_DAY = metrics.META_EXPORT["attribution_values"]["7d_click_1d_view"][0]


def round_of(metric, window="1d_click"):
    return SimpleNamespace(start_date=date(2025, 1, 1), end_date=date(2025, 1, 7),
                           snapshot_json={"plan": {"rules": {"business_metric": metric}}, "attribution_window": window})


def upload(csv_text, window="1d_click", field_mapping=None):
    return SimpleNamespace(csv_text=csv_text, currency="USD", attribution_window=window, field_mapping=field_mapping or {})


def read(row, body):
    issues = []
    rows, mapping = metrics.read_rows(row, body, {"9001": SimpleNamespace(entry_id="e1")},
                                      lambda n, f, c, **p: issues.append(metrics.preflight_issue(n, f, c, **p)))
    return rows, mapping, issues


ADDS = round_of("cost_per_add_to_cart")
HEADER = f"Day,Ad ID,Amount spent (USD),Impressions,Link clicks,{ATC[0]},{SETTING}\n"
#: An order round's export that also has both new columns; its setting would not match a 7-day round.
ORDER_CSV = (f"Day,Ad ID,Amount spent (USD),Impressions,Link clicks,Purchases,Website purchases conversion value,"
             f"{ATC[0]},{SETTING}\n2025-01-01,9001,12.50,1000,30,2,80.00,4,{ONE_DAY}\n"
             f"2025-01-02,9001,11.00,900,25,,,,{ONE_DAY}\n")
#: digest([rows, mapping, issues]) of ORDER_CSV on a 7d_click_1d_view round, computed on main 8079db3 before L2.
READ_BEFORE_L2 = {"cpa": "d30ae7f02a3dcb1f1bb16ae0748bdf6c9a4b5435680881df838ede5c86d2e44d",
                  "roas": "777bfb262de9f6a61ba495760ed8898544b35b50fe4e3ca3d6d6f55b87b1cc46",
                  "ctr": "5d7e9ff301e088740268dc821c80c94c40c2931f36f95579bb835a74f6b5e969"}


class AddsToCartReadingTests(unittest.TestCase):
    def test_an_adds_round_reads_the_adds_column_and_needs_no_orders(self):
        rows, mapping, issues = read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{ONE_DAY}\n"))
        self.assertEqual((rows[0]["adds_to_cart"], mapping["adds_to_cart"], issues), ("4", ATC[0], []))

    def test_meta_attribution_setting_must_match_the_round(self):
        for cell in (SEVEN_DAY, "28-day click"):
            issues = read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{cell}\n"))[2]
            self.assertEqual(issues, [{"row": 2, "field": "attribution_window", "code": "row_attribution_mismatch",
                                       "params": {"expected": ONE_DAY, "found": cell}}])
        for cell in (ONE_DAY, f" {ONE_DAY.upper()} ", ""):
            self.assertEqual(read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{cell}\n"))[2], [])
        no_setting = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks," + ATC[0] + "\n"
                      "2025-01-01,9001,12.50,1000,30,4\n")
        self.assertEqual(read(ADDS, upload(no_setting))[2], [])

    def test_a_seven_day_adds_round_expects_the_seven_day_setting(self):
        seven = round_of("cost_per_add_to_cart", "7d_click_1d_view")
        body = upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{ONE_DAY}\n", "7d_click_1d_view")
        self.assertEqual(read(seven, body)[2], [{"row": 2, "field": "attribution_window", "code": "row_attribution_mismatch",
                                                 "params": {"expected": SEVEN_DAY, "found": ONE_DAY}}])

    def test_order_rounds_and_plan_first_read_exactly_as_before(self):
        for metric, expected in READ_BEFORE_L2.items():
            rows, mapping, issues = read(round_of(metric, "7d_click_1d_view"), upload(ORDER_CSV, "7d_click_1d_view"))
            self.assertEqual(digest([rows, mapping, issues]), expected, metric)
        issues = read(round_of("cpa"), upload(ORDER_CSV, field_mapping={"adds_to_cart": ATC[0]}))[2]
        self.assertEqual(issues[0], {"row": 1, "field": "headers", "code": "unknown_mapping_field"})

    def test_an_empty_adds_cell_is_missing_not_zero(self):
        text = HEADER + f"2025-01-01,9001,12.50,1000,30,-1,{ONE_DAY}\n2025-01-02,9001,11.00,900,25,,{ONE_DAY}\n"
        rows, _, issues = read(ADDS, upload(text))
        self.assertIn({"row": 3, "field": "adds_to_cart", "code": "missing_value"}, issues)
        self.assertIsNone(rows[1]["adds_to_cart"])
        self.assertIn({"row": 2, "field": "adds_to_cart", "code": "invalid_nonnegative_number"}, issues)

    def test_an_adds_round_without_the_column_says_what_is_missing(self):
        text = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks\n"
                "2025-01-01,9001,12.50,1000,30\n2025-01-02,9001,11.00,900,25\n")
        issues = read(ADDS, upload(text))[2]
        self.assertEqual(issues[0], {"row": 1, "field": "adds_to_cart", "code": "required_column_missing"})
        self.assertEqual([(i["field"], i["code"]) for i in issues[1:]], [("adds_to_cart", "missing_value")] * 2)

    def test_website_adds_to_cart_reads_and_both_columns_are_ambiguous(self):
        only = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks," + ATC[1] + "\n2025-01-01,9001,12.50,1000,30,4\n")
        self.assertEqual(read(ADDS, upload(only))[1]["adds_to_cart"], ATC[1])
        both = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks," + ",".join(ATC) + "\n2025-01-01,9001,12.50,1000,30,4,4\n")
        self.assertIn({"row": 1, "field": "adds_to_cart", "code": "ambiguous_column_mapping",
                       "params": {"columns": list(ATC)}}, read(ADDS, upload(both))[2])

    def test_the_adds_column_can_be_mapped_by_hand(self):
        text = "Day,Ad ID,Amount spent (USD),Impressions,Link clicks,ATC (website)\n2025-01-01,9001,12.50,1000,30,4\n"
        rows, mapping, issues = read(ADDS, upload(text, field_mapping={"adds_to_cart": "ATC (website)"}))
        self.assertEqual((rows[0]["adds_to_cart"], mapping["adds_to_cart"], issues), ("4", "ATC (website)", []))
        issues = read(ADDS, upload(text, field_mapping={"add_to_carts": "ATC (website)"}))[2]
        self.assertIn({"row": 1, "field": "headers", "code": "unknown_mapping_field"}, issues)


if __name__ == "__main__":
    unittest.main()
