"""The quote of the pictures of the ways of telling a ladder test goes on with (#317, test-ladder design §5.6).

The ladder runs through the real endpoints on the Acme Charge Home ads of ``tests.test_marketing_ladder_rounds``:
claim a1 won the claims round and is told two ways (c1_1, c1_2), one passed picture each. The quote adds up the
most each separate paid call of the page may cost: one drafting call for the new ways of telling, the pictures
and their checks. No paid call is made.
"""
from copy import deepcopy
from datetime import date
from decimal import Decimal
from unittest.mock import patch

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import new_id
from app.entitlements.cost_models import SpendGuardrailRecord
from app.generation import selection
from app.generation.selection import SelectionError
from app.marketing import ai_qc, first_batch, ladder
from app.marketing.ad_tests_contracts import MarketingLadderGenerationAnswers, MarketingLadderGenerationQuote
from app.marketing.models import MarketingProjectRecord
from tests.test_marketing_ladder_rounds import NextRoundFixtures
from tests.test_marketing_planning import MarketingPlanningFixtures
from tests.test_marketing_ideas_revisions import RevisionFixtures
from tests.test_marketing_test_schedule import days


class GenerationFixtures(NextRoundFixtures, RevisionFixtures):
    def generation_quote(self, test_id, expect=200, **query) -> dict:
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder/generation-quote",
                                   params={"kind": "expressions", **query})
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingLadderGenerationQuote.model_validate(response.json())
            self.assertNotIn("etag", response.headers)
            self.assertNotIn("location", response.headers)
        return response.json()

    def claims_won(self, adds_by_claim, **kwargs) -> tuple[dict, dict]:
        """``claims_round`` with the product's first batch finished, so the ideas may be added to."""
        test, project = self.claims_round(adds_by_claim, **kwargs)
        self.drain()
        return test, project

    def unavailable(self, quote, reason):
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["maximum_cost"]), (False, reason, "0"))

    def drafts(self, project, mode="mock") -> dict:
        """The generation drafts of the ideas by combination id (the same settings reuse the first batch's)."""
        current = self.read_ideas(project)
        image = {"provider": "mock", "model": "mock-v1"} if mode == "mock" else {"provider": "openai",
                                                                                 "model": config.OPENAI_IMAGE_MODEL}
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/generation-drafts",
                                    headers=self.headers(current["revision"]), json=image)
        self.assertEqual(response.status_code, 201, response.text)
        return {d["combination_id"]: d["draft_id"] for d in response.json()["drafts"]}

    def submit(self, draft_id):
        """One draft previewed and submitted; the Worker has not made its image yet."""
        draft, preview = self.preview(draft_id)
        self.assertEqual(preview.status_code, 201, preview.text)
        run = self.client.post("/api/v1/generation/runs", headers=self.headers(draft["revision"]),
                               json={"preview_id": preview.json()["id"], "preview_hash": preview.json()["preview_hash"]})
        self.assertEqual(run.status_code, 202, run.text)

    def ways(self, quote) -> dict:
        return {w["combination_id"]: (w["images"], w["missing"]) for w in quote["ways_of_telling"]}

    def edit_ideas(self, project, change):
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            ideas_json = deepcopy(row.ideas_json)
            change(ideas_json)
            row.ideas_json = ideas_json

    def limit_the_workspace_to(self, extra: Decimal):
        """The Workspace's budget limits at what it has used plus ``extra``: each call alone fits, a total over it does not."""
        with tenant_session(self.context) as session:
            row = session.get(SpendGuardrailRecord, self.context.workspace_id)
            row.rolling_24h_limit = row.period_limit = row.outstanding_exposure_limit = Decimal("0")
            row.per_operation_limit = Decimal("2")
        with tenant_session(self.context) as session:
            with self.assertRaises(SelectionError) as raised:
                selection.check_guardrail(session, self.context, Decimal("0"))
        used = Decimal(raised.exception.params["amount"])
        with tenant_session(self.context) as session:
            row = session.get(SpendGuardrailRecord, self.context.workspace_id)
            row.rolling_24h_limit = row.period_limit = row.outstanding_exposure_limit = used + extra


class GenerationQuoteTests(GenerationFixtures):
    def test_two_new_ways_and_the_second_pictures(self):
        test, project = self.claims_won({"a1": "20"})
        quote = self.generation_quote(test["id"], count=2)
        angle = next(a for a in self.read_ideas(project)["ideas"]["angles"] if a["id"] == quote["claim_id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["kind"], quote["count"],
                          quote["images_each"], quote["execution_mode"], quote["currency"], quote["test_id"]),
                         (True, None, "expressions", 2, ladder.IMAGES_PER_WAY, "mock", "USD", test["id"]))
        self.assertEqual((quote["claim_id"], len(angle["expressions"])), ("a1", 2))
        self.assertEqual([w["expression_id"] for w in quote["ways_of_telling"]], [e["id"] for e in angle["expressions"]])
        self.assertEqual(self.ways(quote), {"c1_1": (1, 1), "c1_2": (1, 1)})
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("ways_of_telling", 1), ("images", 6), ("checks", 6)])
        self.assertEqual((quote["maximum_cost"], quote["image_provider"]), ("0", "mock"))

    def test_the_byok_maximum_adds_up_each_call(self):
        test, _ = self.claims_won({"a1": "20"}, mode="byok")
        quote = self.generation_quote(test["id"], count=2)
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["execution_mode"]), (True, None, "byok"))
        planner = self.client.get("/api/v1/marketing/capabilities").json()["paid"]
        with tenant_session(self.context) as session:
            check = ai_qc.mode_capability(session, self.context, "byok")["unit_maximum"]
        image = first_batch.money(selection.maximum_unit_cost("openai", config.OPENAI_IMAGE_MODEL, "1K"))
        steps = {s["step"]: s for s in quote["steps"]}
        self.assertEqual((steps["ways_of_telling"]["unit_maximum"], steps["images"]["unit_maximum"],
                          steps["checks"]["unit_maximum"]),
                         (first_batch.money(Decimal(planner["maximum_cost"])), image, first_batch.money(Decimal(check))))
        for step in steps.values():
            self.assertEqual(Decimal(step["maximum_cost"]), Decimal(step["unit_maximum"]) * step["quantity"])
        self.assertEqual(Decimal(quote["maximum_cost"]), sum(Decimal(s["maximum_cost"]) for s in steps.values()))
        self.assertGreater(Decimal(quote["maximum_cost"]), 0)
        self.assertEqual((quote["image_provider"], quote["image_model"]), ("openai", config.OPENAI_IMAGE_MODEL))

    def test_pictures_on_the_way_and_rejected_ones(self):
        test, project = self.claims_won({"a1": "20"})
        draft = self.drafts(project)["c1_1"]
        self.make(draft)  # the same draft again: one more picture of the same combination
        quote = self.generation_quote(test["id"], count=1)
        self.assertEqual(self.ways(quote), {"c1_1": (2, 0), "c1_2": (1, 1)})
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("ways_of_telling", 1), ("images", 3), ("checks", 3)])
        self.pass_ads(project, "c1_1", decision="rejected")  # the newest picture of c1_1
        self.assertEqual(self.ways(self.generation_quote(test["id"], count=1)), {"c1_1": (1, 1), "c1_2": (1, 1)})
        self.submit(draft)  # one on the way counts as one
        self.assertEqual(self.ways(self.generation_quote(test["id"], count=1)), {"c1_1": (2, 0), "c1_2": (1, 1)})

    def test_count_zero_only_fills(self):
        test, _ = self.claims_won({"a1": "20"})
        quote = self.generation_quote(test["id"], count=0)
        self.assertEqual((quote["available"], quote["count"]), (True, 0))
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("ways_of_telling", 0), ("images", 2), ("checks", 2)])

    def test_without_a_winner_the_ways_of_telling_are_not_available(self):
        test, _ = self.claims_won({})  # no claim won
        self.unavailable(self.generation_quote(test["id"]), "step_not_available")

    def test_the_round_must_be_evaluated_and_current(self):
        test, _ = self.started()
        self.unavailable(self.generation_quote(test["id"]), "round_not_evaluated")
        row = self.deliver(test["id"], {"c1_1": "20", "c1_2": "20"})
        self.drain()
        self.assertTrue(self.generation_quote(test["id"])["available"])
        self.adds_report(test["id"], row["id"], days(date(2025, 1, 1), 7))  # a report after the evaluation
        self.unavailable(self.generation_quote(test["id"]), "round_not_evaluated")

    def test_an_ended_ladder_has_no_more_pictures(self):
        test, _ = self.claims_won({"a1": "20"})
        self.end_ladder(test["id"])
        quote = self.generation_quote(test["id"])
        self.unavailable(quote, "ladder_ended")
        self.assertEqual((quote["claim_id"], quote["ways_of_telling"], quote["steps"]), (None, [], []))

    def test_a_claim_without_room_and_a_drafting_in_the_works(self):
        test, project = self.claims_won({"a1": "20"})

        def seven(doc):
            angle = next(a for a in doc["angles"] if a["id"] == "a1")
            for n in range(5):
                expression = {**deepcopy(angle["expressions"][0]), "id": f"e1_x{n}", "visual_mechanism": f"other: way {n}"}
                angle["expressions"].append(expression)
                doc["combinations"].append({**deepcopy(doc["combinations"][0]), "id": f"c1_x{n}", "angle_id": "a1",
                                            "expression_id": expression["id"]})
        self.edit_ideas(project, seven)
        full = self.generation_quote(test["id"], count=2)
        self.unavailable(full, "ideas_full")
        self.assertEqual(self.generation_quote(test["id"], count=1)["unavailable_reason"], None)
        self.assertEqual((full["claim_id"], len(full["ways_of_telling"]), full["steps"] != []), ("a1", 7, True))

    def test_a_drafting_in_the_works(self):
        test, project = self.claims_won({"a1": "20"})
        self.add(project, {"kind": "expression", "angle_id": "a1"})
        self.unavailable(self.generation_quote(test["id"], count=1), "planning_in_progress")

    def test_without_the_ideas_nothing_is_quoted_but_the_claim(self):
        test, project = self.claims_won({"a1": "20"})
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, project["id"]).state = "input"
        quote = self.generation_quote(test["id"])
        self.unavailable(quote, "ideas_not_ready")
        self.assertEqual((quote["claim_id"], quote["ways_of_telling"], quote["steps"]), ("a1", [], []))

    def test_a_price_missing_and_a_budget_too_small_for_the_total(self):
        test, _ = self.claims_won({"a1": "20"}, mode="byok")
        with patch.object(config, "GENERATION_MAX_COSTS_JSON", "{}"):
            missing = self.generation_quote(test["id"], count=2)
        self.unavailable(missing, "price_unavailable")
        self.assertEqual([s["step"] for s in missing["steps"]], ["ways_of_telling", "images", "checks"])
        self.limit_the_workspace_to(Decimal("0.5"))  # each call fits (at most 0.1), the 0.7 in all does not
        self.unavailable(self.generation_quote(test["id"], count=2), "budget_exceeded")
        self.assertTrue(self.generation_quote(test["id"], count=0)["available"])

    def test_a_per_call_limit_under_the_total_does_not_block_the_quote(self):
        test, _ = self.claims_won({"a1": "20"}, mode="byok")
        self.limit_the_workspace_to(Decimal("5"))
        with tenant_session(self.context) as session:  # each call at most 0.1, the 0.7 in all is over this
            session.get(SpendGuardrailRecord, self.context.workspace_id).per_operation_limit = Decimal("0.2")
        quote = self.generation_quote(test["id"], count=2)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        self.assertEqual(Decimal(quote["maximum_cost"]), Decimal("0.7"))
        with tenant_session(self.context) as session:
            self.assertEqual(selection.check_guardrail(session, self.context, Decimal("0.7")).per_operation_limit, Decimal("0.2"))
            with self.assertRaises(SelectionError) as raised:
                selection.check_budget(session, self.context, Decimal("0.7"))
            self.assertEqual(raised.exception.params["limit"], "0.2")

    def test_quoting_writes_nothing(self):
        test, project = self.claims_won({"a1": "20"})
        before = self.written(test["id"], project["id"])
        for count in (0, 1, 3):
            self.generation_quote(test["id"], count=count)
        self.assertEqual(self.written(test["id"], project["id"]), before)


class GenerationQuoteAccessTests(GenerationFixtures):
    def test_another_workspace_reads_a_missing_test_and_a_plain_test_is_not_a_ladder(self):
        test, project = self.claims_won({"a1": "20"})
        self.use(self._make_context())
        theirs = self.client.get(f"/api/v1/marketing/tests/{test['id']}/ladder/generation-quote", params={"kind": "expressions"})
        missing = self.client.get(f"/api/v1/marketing/tests/{new_id('mp')}/ladder/generation-quote", params={"kind": "expressions"})
        self.assertEqual((theirs.status_code, theirs.json()["code"]), (404, "marketing_test_not_found"))
        self.assertEqual((theirs.status_code, theirs.json()["code"], theirs.json()["detail"]),
                         (missing.status_code, missing.json()["code"], missing.json()["detail"]))
        self.use(self.context)
        step_two, _ = self.make_test(source=project["id"], freeze=False)
        plain = self.client.get(f"/api/v1/marketing/tests/{step_two}/ladder/generation-quote", params={"kind": "expressions"})
        self.assertEqual((plain.status_code, plain.json()["code"]), (404, "marketing_ladder_not_found"))
        self.assertTrue(self.generation_quote(test["id"])["available"])

    def test_the_answers_are_checked(self):
        test, _ = self.claims_won({"a1": "20"})
        for query in ({"kind": "elements"}, {"kind": "expressions", "count": 4}, {"kind": "expressions", "count": -1}):
            response = self.client.get(f"/api/v1/marketing/tests/{test['id']}/ladder/generation-quote", params=query)
            self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(MarketingLadderGenerationAnswers(kind="expressions").count, 2)


class CheckBudgetTests(MarketingPlanningFixtures):
    """``check_budget`` answers as it did before ``check_guardrail`` was split out of it."""

    def refused(self, amount):
        with tenant_session(self.context) as session:
            with self.assertRaises(SelectionError) as raised:
                selection.check_budget(session, self.context, amount)
        return raised.exception.code, raised.exception.params

    def test_check_budget_is_unchanged(self):
        self.assertEqual(self.refused(Decimal("1"))[0], "guardrail_required")
        self.paid_setup()  # per call 1, 24 hours 5, period 5, outstanding 5
        with tenant_session(self.context) as session:
            self.assertEqual(selection.check_budget(session, self.context, Decimal("1")).per_operation_limit, Decimal("1"))
        cap = min(config.MAX_COST_PER_RUN, config.MARKETAI_PLATFORM_MAX_PER_OPERATION)
        self.assertEqual(self.refused(cap + 1),
                         ("budget_exceeded", {"limit": format(cap.normalize(), "f"), "amount": format((cap + 1).normalize(), "f"),
                                              "currency": "USD"}))
        self.assertEqual(self.refused(Decimal("2")), ("budget_exceeded", {"limit": "1", "amount": "2", "currency": "USD"}))
        with tenant_session(self.context) as session:
            session.get(SpendGuardrailRecord, self.context.workspace_id).per_operation_limit = Decimal("4")
            session.get(SpendGuardrailRecord, self.context.workspace_id).rolling_24h_limit = Decimal("3")
        self.assertEqual(self.refused(Decimal("4")), ("budget_exceeded", {"limit": "3", "amount": "4", "currency": "USD"}))
        with tenant_session(self.context) as session:
            session.get(SpendGuardrailRecord, self.context.workspace_id).budget_currency = "EUR"
        self.assertEqual(self.refused(Decimal("1"))[0], "currency_unsupported")

    def test_the_guardrail_alone_has_no_call_cap(self):
        self.paid_setup()
        with tenant_session(self.context) as session:
            row = session.get(SpendGuardrailRecord, self.context.workspace_id)
            row.per_operation_limit = row.rolling_24h_limit = row.period_limit = row.outstanding_exposure_limit = Decimal("50")
            cap = min(config.MAX_COST_PER_RUN, config.MARKETAI_PLATFORM_MAX_PER_OPERATION)
            self.assertEqual(selection.check_guardrail(session, self.context, cap + 1).workspace_id, self.context.workspace_id)
            with self.assertRaises(SelectionError) as raised:
                selection.check_budget(session, self.context, cap + 1)
            self.assertEqual(raised.exception.code, "budget_exceeded")
            with self.assertRaises(SelectionError) as over:
                selection.check_guardrail(session, self.context, Decimal("51"))
            self.assertEqual((over.exception.code, over.exception.params["limit"]), ("budget_exceeded", "50"))
