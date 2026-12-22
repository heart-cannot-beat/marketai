"""The quote of the pictures of the ways of telling a ladder test goes on with (#317, test-ladder design §5.6).

The ladder runs through the real endpoints on the Acme Charge Home ads of ``tests.test_marketing_ladder_rounds``:
claim a1 won the claims round and is told two ways (c1_1, c1_2), one passed picture each. The quote adds up the
most each separate paid call of the page may cost: one drafting call for the new ways of telling, the pictures
and their checks. The quote itself is read-only and pays for nothing; the BYOK tests that follow the page's way
through the calls make them with the fake model and the Controlled Mock's pictures, never a real provider.
"""
import json
from copy import deepcopy
from datetime import date
from decimal import Decimal
from unittest.mock import patch

from sqlalchemy import select

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import GenerationRunRecord, new_id
from app.entitlements.cost_models import SpendGuardrailRecord, SpendReservationRecord
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.generation import selection
from app.generation.selection import SelectionError
from app.marketing import ad_test_plans, ai_qc, first_batch, ideas, ideas_contracts, ladder, ladder_rounds
from app.marketing.ad_tests_contracts import MarketingLadderGenerationAnswers, MarketingLadderGenerationQuote
from app.marketing.ai_qc_models import MarketingAIQCRecord
from app.marketing.models import MarketingFirstBatchRecord, MarketingProjectRecord
from tests.test_marketing_ladder_rounds import NextRoundFixtures
from tests.test_marketing_auto_checks import ImagesCancelledMeanwhile
from tests.test_marketing_ideas_checks import IMAGE_JOBS, IdeasChecksFixtures
from tests.test_marketing_planning import MarketingPlanningFixtures
from tests.test_marketing_ideas_renewal import RenewalFixtures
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


class ExpressionsImages(GenerationFixtures, IdeasChecksFixtures):
    def reservation_maximums(self) -> dict:
        with tenant_session(self.context) as session:
            return {r.id: r.maximum_budget_amount for r in session.scalars(select(SpendReservationRecord).where(
                SpendReservationRecord.workspace_id == self.context.workspace_id)).all()}

    def make_expression_images(self, test_id, count=2, mode="mock") -> dict:
        """The page's way (F4) from the quote to a claim whose ways of telling all have ``ladder.IMAGES_PER_WAY``
        passed pictures: read the quote, add ``count`` ways of telling and let the Worker draft them, prepare the
        drafts at the new ideas revision, make each picture the quote says is missing (a second picture is the
        same combination's draft submitted again, each its own run and reservation), start the automatic checks
        of the new pictures, verify them and pass them.

        Returns ``quote`` (read first), ``project``, ``new_ways`` (the new combination ids), ``new_ads`` (the new
        pictures' asset version ids by combination id) and ``reserved`` (every reservation made since the quote,
        by id, with its maximum) and ``checks`` (the new checks' reservations among them)."""
        quote = self.generation_quote(test_id, count=count)
        self.assertTrue(quote["available"], quote["unavailable_reason"])
        with tenant_session(self.context) as session:
            ideas_row, _ = ladder_rounds.source(session, self.context, session.get(MarketingProjectRecord, test_id))
            project = {"id": ideas_row.id}
        angle_id, before = quote["claim_id"], self.read_ideas(project)
        seen_ads = {ad["asset_version_id"] for ad in before["ads"]}
        seen_combinations = {c["id"] for c in before["ideas"]["combinations"]}
        reserved_before = self.reservation_maximums()
        if count > 0:
            if mode == "byok":  # the fake model answers the drafting with the Controlled Mock's example addition
                self.planning_answers.insert(0, ideas.example_addition)
            hash_ = self.client.get("/api/v1/marketing/capabilities").json()["paid"]["quote_hash"] if mode == "byok" else ""
            self.add(project, {"kind": "expression", "angle_id": angle_id, "count": count,
                               "executions": ladder.IMAGES_PER_WAY}, mode=mode, quote_hash=hash_)
            self.drain()
            after = self.read_ideas(project)
            self.assertEqual(after["latest_call"]["state"], "succeeded", after["latest_call"])
        else:
            after = before
        new_ways = [c["id"] for c in after["ideas"]["combinations"] if c["id"] not in seen_combinations]
        self.assertEqual(len(new_ways), count)
        drafts = self.drafts(project, mode)
        wanted = {w["combination_id"]: w["missing"] for w in quote["ways_of_telling"]}
        wanted.update({combination_id: ladder.IMAGES_PER_WAY for combination_id in new_ways})
        for combination_id, missing in wanted.items():
            for _ in range(missing):
                self.make(drafts[combination_id])
        made = [ad for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] not in seen_ads]
        self.assertEqual(len(made), sum(wanted.values()))
        reserved_images = self.reservation_maximums()
        checks = self.checks_quote(project, mode)
        self.assertEqual(sorted(checks["asset_version_ids"]), sorted(ad["asset_version_id"] for ad in made))
        self.start_checks(project, mode, quote_hash=checks["quote_hash"])
        self.drain()
        self.verify(project, fact_ids=["f1", "f2", "f3"], ads=sorted({ad["combination_id"] for ad in made}))
        for ad in made:
            response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{ad['asset_version_id']}/qc",
                                        json={"decision": "passed", "reasons": [], "note": ""},
                                        headers={"Idempotency-Key": new_id("k")})
            self.assertEqual(response.status_code, 200, response.text)
        reserved = {key: value for key, value in self.reservation_maximums().items() if key not in reserved_before}
        return {"quote": quote, "project": project, "new_ways": new_ways, "wanted": wanted,
                "new_ads": {ad["combination_id"]: [a["asset_version_id"] for a in made if a["combination_id"] == ad["combination_id"]]
                            for ad in made},
                "reserved": reserved, "image_reserved": {k: v for k, v in reserved_images.items() if k not in reserved_before},
                "checks": checks}


class GenerationQuoteTests(ExpressionsImages):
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
                         [("ways_of_telling", 1), ("images", 3), ("checks", 4)])  # the made second picture is unchecked
        self.pass_ads(project, "c1_1", decision="rejected")  # the newest picture of c1_1
        self.assertEqual(self.ways(self.generation_quote(test["id"], count=1)), {"c1_1": (1, 1), "c1_2": (1, 1)})
        self.submit(draft)  # one on the way counts as one
        self.assertEqual(self.ways(self.generation_quote(test["id"], count=1)), {"c1_1": (2, 0), "c1_2": (1, 1)})

    def test_a_made_picture_not_yet_checked_and_one_on_the_way_are_priced_by_the_checks(self):
        test, project = self.claims_won({"a1": "20"})
        draft = self.drafts(project)["c1_1"]
        self.make(draft)  # c1_1's second picture is made and not checked; c1_2 lacks one
        quote = self.generation_quote(test["id"], count=0)
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("ways_of_telling", 0), ("images", 1), ("checks", 2)])  # the picture to make + the made one
        self.submit(draft)  # one more on the way: unchecked once it is made
        quote = self.generation_quote(test["id"], count=0)
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("ways_of_telling", 0), ("images", 1), ("checks", 3)])

    def test_the_checks_are_one_call_for_the_per_call_limit(self):
        test, _ = self.claims_won({"a1": "20"}, mode="byok")
        self.limit_the_workspace_to(Decimal("5"))
        steps = {s["step"]: s for s in self.generation_quote(test["id"], count=0)["steps"]}
        check, picture = Decimal(steps["checks"]["unit_maximum"]), Decimal(steps["images"]["unit_maximum"])
        self.assertEqual(steps["checks"]["quantity"], 2)
        self.assertLess(picture, 2 * check)
        with tenant_session(self.context) as session:  # each call alone fits, the two checks together do not
            session.get(SpendGuardrailRecord, self.context.workspace_id).per_operation_limit = max(check, picture)
        self.unavailable(self.generation_quote(test["id"], count=0), "budget_exceeded")
        with tenant_session(self.context) as session:
            session.get(SpendGuardrailRecord, self.context.workspace_id).per_operation_limit = 2 * check
        self.assertTrue(self.generation_quote(test["id"], count=0)["available"])

    def test_a_missing_image_key_is_the_first_price_reason(self):
        test, _ = self.claims_won({"a1": "20"}, mode="byok")
        absent = {}
        with patch("app.generation.credential_binding.resolve_generation_credential", return_value=absent):
            self.unavailable(self.generation_quote(test["id"], count=2), "openai_key_required")
            with patch.object(config, "GENERATION_MAX_COSTS_JSON", "{}"):  # a missing price comes after the key
                self.unavailable(self.generation_quote(test["id"], count=2), "openai_key_required")
            # a mock test needs no key; nothing to make needs none either
        self.assertTrue(self.generation_quote(test["id"], count=2)["available"])

    def test_the_ways_the_latest_round_has_are_marked(self):
        test, project = self.claims_won({"a1": "20"})
        before = self.generation_quote(test["id"], count=1)
        self.assertEqual({w["combination_id"]: w["in_latest_round"] for w in before["ways_of_telling"]},
                         {"c1_1": True, "c1_2": True})
        self.add(project, {"kind": "expression", "angle_id": "a1"})
        self.drain()
        after = self.generation_quote(test["id"], count=1)
        self.assertEqual(len(after["ways_of_telling"]), 3)
        self.assertEqual([w["in_latest_round"] for w in after["ways_of_telling"]], [True, True, False])

    def test_count_zero_only_fills(self):
        test, _ = self.claims_won({"a1": "20"})
        quote = self.generation_quote(test["id"], count=0)
        self.assertEqual((quote["available"], quote["count"]), (True, 0))
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("ways_of_telling", 0), ("images", 2), ("checks", 2)])

    def test_a_way_of_telling_counts_its_original_s_pictures_only(self):  # #334
        test, project = self.claims_won({"a1": "20"})
        self.add_version(project, "c1_1", "scene", "driveway")  # a passed version is not a picture of the way's original
        self.assertEqual(self.ways(self.generation_quote(test["id"], count=0)), {"c1_1": (1, 1), "c1_2": (1, 1)})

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

    def test_a_claim_without_room_for_more_ways(self):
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
        steps = {s["step"]: s for s in self.generation_quote(test["id"], count=2)["steps"]}
        dearest = max(Decimal(steps["ways_of_telling"]["unit_maximum"]), Decimal(steps["images"]["unit_maximum"]),
                      Decimal(steps["checks"]["maximum_cost"]))  # the checks are one call
        with tenant_session(self.context) as session:  # the dearest call fits, the 0.7 in all is over this
            session.get(SpendGuardrailRecord, self.context.workspace_id).per_operation_limit = dearest
        quote = self.generation_quote(test["id"], count=2)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        self.assertEqual(Decimal(quote["maximum_cost"]), Decimal("0.7"))
        with tenant_session(self.context) as session:
            self.assertEqual(selection.check_guardrail(session, self.context, Decimal("0.7")).per_operation_limit, dearest)
            with self.assertRaises(SelectionError) as raised:
                selection.check_budget(session, self.context, Decimal("0.7"))
            self.assertEqual(Decimal(raised.exception.params["limit"]), dearest)

    def test_quoting_writes_nothing(self):
        test, project = self.claims_won({"a1": "20"})
        before = self.written(test["id"], project["id"])
        for count in (0, 1, 3):
            self.generation_quote(test["id"], count=count)
        self.assertEqual(self.written(test["id"], project["id"]), before)


class FirstBatchSupplierTests(ExpressionsImages):
    """The pictures a ladder adds are made by whoever made the product's first batch (#366, design §5.9)."""

    def setUp(self):
        super().setUp()
        self.test, self.project = self.claims_won({"a1": "20"}, mode="byok")
        prices = json.loads(config.GENERATION_MAX_COSTS_JSON)
        self.prices({**prices, "mage": {"mango-v4": {"1K": "0.12"}, "seedream-5.5": {"1K": "0.2"}}})

    def prices(self, table):
        patcher = patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps(table))
        patcher.start()
        self.addCleanup(patcher.stop)

    def first_batch_made_with(self, provider, model):
        """As if the product's first batch had started with this supplier and model (``first_batch.start``)."""
        with tenant_session(self.context) as session:
            batch = session.scalar(select(MarketingFirstBatchRecord).where(
                MarketingFirstBatchRecord.workspace_id == self.context.workspace_id,
                MarketingFirstBatchRecord.project_id == self.project["id"]))
            batch.progress_json = {**batch.progress_json, "image": first_batch.image_choice("byok", provider, model)}

    def bind(self, provider, ctx=None):
        ctx = ctx or self.context
        with tenant_session(ctx) as session:
            admin = CredentialAdmin(CredentialProtector.local_only())
            credential = admin.create(session, self.owner_ctx(ctx), credential_key=f"{provider}-key", provider=provider,
                                      plaintext=b"fixture-mage-key")
            admin.bind(session, self.owner_ctx(ctx), binding_scope="generation", provider=provider,
                       credential_version_id=credential.credential_version_id)

    def image_step(self, quote):
        return next(step for step in quote["steps"] if step["step"] == "images")

    def test_the_new_pictures_follow_the_first_batch_s_supplier_model_and_price(self):
        default = self.generation_quote(self.test["id"], count=2)
        self.assertEqual((default["image_provider"], default["image_model"]), ("openai", config.OPENAI_IMAGE_MODEL))
        self.bind("mage")
        self.first_batch_made_with("mage", "mango-v4")
        quote = self.generation_quote(self.test["id"], count=2)
        self.assertEqual((quote["available"], quote["unavailable_reason"]), (True, None))
        self.assertEqual((quote["image_provider"], quote["image_model"]), ("mage", "mango-v4"))
        images = self.image_step(quote)
        self.assertEqual((images["quantity"], images["unit_maximum"], Decimal(images["maximum_cost"])),
                         (6, "0.12", Decimal("0.72")))
        # Only the pictures are priced differently from the default supplier's quote.
        self.assertEqual(Decimal(quote["maximum_cost"]) - Decimal(default["maximum_cost"]),
                         Decimal(images["maximum_cost"]) - Decimal(self.image_step(default)["maximum_cost"]))
        # Another model of that supplier is followed too, at its own price.
        self.first_batch_made_with("mage", "seedream-5.5")
        quote = self.generation_quote(self.test["id"], count=2)
        self.assertEqual((quote["image_model"], self.image_step(quote)["unit_maximum"]), ("seedream-5.5", "0.2"))
        self.first_batch_made_with("mage", "mango-v4")
        with tenant_session(self.context) as session:
            image = first_batch.project_image(session, self.context, self.project["id"], "byok")
        self.assertEqual((image["provider"], image["model"], image["format"]), ("mage", "mango-v4", first_batch.IMAGE_FORMAT))

    def test_a_model_its_supplier_no_longer_offers_is_replaced_within_that_supplier(self):
        from app.providers.router import get_provider
        self.bind("mage")
        self.first_batch_made_with("mage", "mango-v3-retired")
        quote = self.generation_quote(self.test["id"], count=2)
        # The pictures stay with the supplier that made the first batch, on its current default model.
        self.assertEqual((quote["available"], quote["image_provider"], quote["image_model"]),
                         (True, "mage", get_provider("mage").default_model))
        # An OpenAI first batch on a model OpenAI shut down gets the deployment's model, as before (#311).
        self.first_batch_made_with("openai", "gpt-image-retired")
        quote = self.generation_quote(self.test["id"], count=2)
        self.assertEqual((quote["available"], quote["image_provider"], quote["image_model"]),
                         (True, "openai", config.OPENAI_IMAGE_MODEL))

    def test_the_supplier_s_key_gone_since_is_asked_for_by_name(self):
        self.first_batch_made_with("mage", "mango-v4")  # and no Mage key in this Workspace
        quote = self.generation_quote(self.test["id"], count=2)
        self.unavailable(quote, "image_key_required")
        self.assertEqual((quote["image_provider"], quote["image_model"]), ("mage", "mango-v4"))
        # Another Workspace's key is never this Workspace's.
        other = self._make_context()
        self.bind("mage", ctx=other)
        self.unavailable(self.generation_quote(self.test["id"], count=2), "image_key_required")
        # Nothing to make needs no key.
        self.bind("mage")
        self.assertTrue(self.generation_quote(self.test["id"], count=2)["available"])

    def test_the_supplier_s_price_gone_since_is_the_reason(self):
        self.bind("mage")
        self.first_batch_made_with("mage", "mango-v4")
        self.prices({"openai": json.loads(config.GENERATION_MAX_COSTS_JSON)["openai"]})
        quote = self.generation_quote(self.test["id"], count=2)
        self.unavailable(quote, "price_unavailable")
        self.assertEqual(quote["image_provider"], "mage")

    def test_the_example_mode_and_a_project_without_a_first_batch_keep_the_default(self):
        with tenant_session(self.context) as session:
            self.assertEqual(first_batch.project_image(session, self.context, self.project["id"], "mock")["provider"], "mock")
            self.assertEqual(first_batch.project_image(session, self.context, None, "byok"),
                             first_batch.image_choice("byok"))
            self.assertEqual(first_batch.project_image(session, self.context, "mp_missing", "byok"),
                             first_batch.image_choice("byok"))
        # Another Workspace does not read this project's first batch.
        self.bind("mage")
        self.first_batch_made_with("mage", "mango-v4")
        other = self._make_context()
        with tenant_session(other) as session:
            self.assertEqual(first_batch.project_image(session, other, self.project["id"], "byok"),
                             first_batch.image_choice("byok"))


class OrderedChecksTests(ExpressionsImages):
    """Pictures confirmed together with their check (#381): the quote asks for no second one."""

    def setUp(self):
        super().setUp()
        patcher = patch.object(config, "PASS_IS_CHECK_ENABLED", True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.test, self.project = self.claims_won({"a1": "20"}, mode="byok")
        self.assertEqual(self.checks_counted(), 0)

    def checks_counted(self) -> int:
        """The pictures the ``checks`` step counts besides the ones the button makes."""
        steps = {s["step"]: s["quantity"] for s in self.generation_quote(self.test["id"], count=0)["steps"]}
        return steps["checks"] - steps["images"]

    def to_check(self) -> list[str]:
        """The pictures the page's own checks call would check now."""
        return self.checks_quote(self.project, "byok")["asset_version_ids"]

    def order(self, combination_id) -> str:
        """Confirm one more picture of the combination together with its check; its run, not made yet."""
        draft, preview = self.preview(self.drafts(self.project, "byok")[combination_id])
        self.assertEqual(preview.status_code, 201, preview.text)
        ideas_url, preview = f"/api/v1/marketing/ideas/{self.project['id']}", preview.json()
        quote = self.client.get(f"{ideas_url}/image-quotes/{preview['id']}").json()
        started = self.client.post(f"{ideas_url}/image-runs", headers=self.headers(draft["revision"]), json={
            "preview_id": preview["id"], "preview_hash": preview["preview_hash"], "quote_hash": quote["quote_hash"]})
        self.assertEqual((started.status_code, started.json()["checked"]), (202, True), started.text)
        return started.json()["generation_run_id"]

    def test_ladder_quote_does_not_count_an_ordered_check_twice(self):
        self.order("c1_1")
        self.assertEqual(self.checks_counted(), 0, "on the way, its check paid for")
        self.submit(self.drafts(self.project, "byok")["c1_2"])
        self.assertEqual(self.checks_counted(), 1, "one on the way without an order has to be checked")
        self.drain(job_types=IMAGE_JOBS)
        self.assertEqual((self.checks_counted(), len(self.to_check())), (1, 1), "both are out, the admission has not run")
        self.drain()
        self.assertEqual((self.checks_counted(), len(self.to_check())), (1, 1), "the ordered one is checked")

    def test_a_refused_ordered_check_is_counted_again(self):
        self.order("c1_1")
        self.drain(job_types=IMAGE_JOBS)
        self.assertEqual((self.checks_counted(), self.to_check()), (0, []))
        with patch.dict("os.environ", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0.06"}):  # dearer than was agreed to
            self.drain()
        self.assertEqual((self.checks_counted(), len(self.to_check())), (1, 1))

    def test_a_picture_still_coming_from_a_cancelled_run_is_counted(self):
        """Its order is not used any more (``auto_checks.run_admit``), so its check is the page's once it is out."""
        run_id, counted = self.order("c1_1"), []

        def cancel():
            counted.append(self.checks_counted())
            with tenant_session(self.context) as session:
                revision = session.get(GenerationRunRecord, run_id).revision
            response = self.client.post(f"/api/v1/generation/runs/{run_id}/cancel", headers=self.headers(revision))
            self.assertEqual(response.status_code, 200, response.text)
            counted.append(self.checks_counted())
        self.images = ImagesCancelledMeanwhile(cancel)
        self.drain()
        self.assertEqual((counted, self.checks_counted(), len(self.to_check())), ([0, 1], 1, 1))


class ExpressionsRoundTests(ExpressionsImages):
    def test_the_ways_of_telling_round_has_two_pictures_each(self):
        test, project = self.claims_won({"a1": "20"})
        one_image = ad_test_plans.LADDER_TEXT[self.language(project)]["expressions"]["one_image"]
        thin = self.round_quote(test["id"])  # control: a way with one picture does carry the limitation
        self.assertEqual([len(s["asset_version_ids"]) for s in thin["subjects"]], [1, 1])
        self.assertEqual(sorted(t for t in thin["limitations"] if t in {one_image.format(expression=s["title"]) for s in thin["subjects"]}),
                         sorted(one_image.format(expression=s["title"]) for s in thin["subjects"]))
        done = self.make_expression_images(test["id"], count=2)
        self.assertEqual(len(done["new_ways"]), 2)
        quote = self.round_quote(test["id"])
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["not_exportable"], quote["not_passed"]),
                         (True, None, [], []))
        self.assertEqual(len(quote["subjects"]), 4)
        self.assertEqual({tuple(s["combination_ids"]) for s in quote["subjects"]},
                         {("c1_1",), ("c1_2",), *((c,) for c in done["new_ways"])})
        self.assertEqual([len(s["asset_version_ids"]) for s in quote["subjects"]], [2, 2, 2, 2])
        self.assertFalse([t for s in quote["subjects"] for t in quote["limitations"] if t == one_image.format(expression=s["title"])])
        again = self.generation_quote(test["id"], count=0)
        self.assertEqual([(w["images"], w["missing"]) for w in again["ways_of_telling"]], [(2, 0)] * 4)
        self.assertEqual([(s["step"], s["quantity"]) for s in again["steps"]],
                         [("ways_of_telling", 0), ("images", 0), ("checks", 0)])
        started = self.start_round(test["id"], quote)
        row = self.round_row(started["current_round_id"])
        plan = row["snapshot"]["plan"]
        self.assertEqual(sorted(len(g["combination_ids"]) for g in plan["groups"]), [1, 1, 1, 1])
        self.assertEqual(len(plan["combinations"]), 4)
        self.assertEqual({i for g in plan["groups"] for i in g["combination_ids"]}, {"c1_1", "c1_2", *done["new_ways"]})
        self.assertEqual(sorted(link.asset_version_id for link in self.reuse_links(started["current_round_id"])),
                         sorted(i for s in quote["subjects"] for i in s["asset_version_ids"]))
        self.assertEqual(len(self.reuse_links(started["current_round_id"])), 8)

    def test_each_paid_call_is_reserved_on_its_own(self):
        test, _ = self.claims_won({"a1": "20"}, mode="byok")
        done = self.make_expression_images(test["id"], count=2, mode="byok")
        steps = {s["step"]: s for s in done["quote"]["steps"]}
        self.assertEqual((steps["images"]["quantity"], len(done["image_reserved"])), (6, 6 + 1))  # 6 pictures + the drafting
        self.assertEqual(len(done["reserved"]), 1 + 6 + len(done["checks"]["asset_version_ids"]))
        checks = Decimal(done["checks"]["maximum_cost"])
        self.assertLessEqual(sum(done["reserved"].values(), Decimal("0")), Decimal(done["quote"]["maximum_cost"]))
        self.assertEqual(sum(done["reserved"].values(), Decimal("0")),
                         Decimal(steps["ways_of_telling"]["maximum_cost"]) + Decimal(steps["images"]["maximum_cost"]) + checks)

    def test_a_way_of_telling_whose_picture_was_rejected_gets_two(self):
        test, project = self.claims_won({"a1": "20"})
        self.pass_ads(project, "c1_1", decision="rejected")
        self.assertEqual(self.ways(self.generation_quote(test["id"], count=0))["c1_1"], (0, 2))
        done = self.make_expression_images(test["id"], count=0)
        self.assertEqual(done["new_ways"], [])
        self.assertEqual(self.ways(self.generation_quote(test["id"], count=0)), {"c1_1": (2, 0), "c1_2": (2, 0)})
        quote = self.round_quote(test["id"])
        by_combination = {tuple(s["combination_ids"]): s for s in quote["subjects"]}
        self.assertEqual(len(by_combination[("c1_1",)]["asset_version_ids"]), 2)
        self.assertEqual(set(by_combination[("c1_1",)]["asset_version_ids"]) & set(done["new_ads"]["c1_1"]),
                         set(done["new_ads"]["c1_1"]))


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
        for query in ({"kind": "expressions", "count": 4}, {"kind": "expressions", "count": -1}):
            response = self.client.get(f"/api/v1/marketing/tests/{test['id']}/ladder/generation-quote", params=query)
            self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(MarketingLadderGenerationAnswers(kind="expressions").count, 2)


class WaysWon(ExpressionsImages):
    """A ladder whose latest round compared ways of telling and has a winning one: the ladder of
    ``ExpressionsRoundTests`` played one round further. Claim a1 won, its ways c1_1 and c1_2 have two pictures each
    (or one, with ``pictures=1``), the ways round was played and c1_1 won."""

    def ways_won(self, mode="mock", *, pictures=2, winner=True) -> tuple[dict, dict]:
        test, project = self.claims_won({"a1": "20"}, mode=mode)
        if pictures == 2:
            self.make_expression_images(test["id"], count=0, mode=mode)
        with self.today(date(2025, 1, 20), mode):
            self.start_round(test["id"])
        plan = self.round_row(self.ladder(test["id"])["current_round_id"])["snapshot"]["plan"]
        [won] = [g["id"] for g in plan["groups"] if "c1_1" in g["combination_ids"]]
        self.round_result(test["id"], {won: {"adds_to_cart": "20"}} if winner else {})
        return test, project

    def element_quote(self, test_id, expect=200, **query) -> dict:
        response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder/generation-quote",
                                   params={"kind": "elements", "element": "scene", **query})
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            MarketingLadderGenerationQuote.model_validate(response.json())
            self.assertNotIn("etag", response.headers)
        return response.json()

    def frozen(self, test_id) -> list[str]:
        """The pictures of the winning group of the ways round, as it was frozen."""
        with tenant_session(self.context) as session:
            test = session.get(MarketingProjectRecord, test_id)
            held, won = ladder_rounds.winning_ways(session, self.context, ladder.latest(session, self.context, test).rows)
            return [image for cid, image in ladder_rounds.frozen_images(session, self.context, held) if cid in won["combination_ids"]]

    def with_versions(self, project, element, count=2) -> list[str]:
        """``count`` versions of the original (c1_1) changing ``element``, drafted by the Worker; their combination ids."""
        before = {c["id"] for c in self.read_ideas(project)["ideas"]["combinations"]}
        self.add(project, {"kind": "element_versions", "angle_id": "a1", "expression_id": "e1_1", "element": element,
                           "count": count})
        self.drain(job_types=("marketing.plan",))
        after = self.read_ideas(project)
        self.assertEqual(after["latest_call"]["state"], "succeeded", after["latest_call"])
        return [c["id"] for c in after["ideas"]["combinations"] if c["id"] not in before]

    def version_drafts(self, project, bases) -> list[dict]:
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/generation-drafts",
                                    headers=self.headers(self.read_ideas(project)["revision"]),
                                    json={"provider": "mock", "model": "mock-v1", "base_asset_version_ids": bases})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["drafts"]


class ElementsQuoteTests(WaysWon):
    """``kind=elements``: the versions of the way of telling that won the latest ways-of-telling round."""

    def test_two_scene_versions_of_the_winning_way(self):
        test, _ = self.ways_won()
        quote = self.element_quote(test["id"], count=2)
        bases = self.frozen(test["id"])
        self.assertEqual(len(bases), 2)
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["kind"], quote["element"], quote["count"],
                          quote["execution_mode"], quote["claim_id"], quote["expression_id"]),
                         (True, None, "elements", "scene", 2, "mock", "a1", "e1_1"))
        self.assertEqual((quote["base_asset_version_ids"], quote["images_each"]), (bases, 2))
        self.assertEqual((quote["versions"], quote["ways_of_telling"]), ([], []))
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("element_versions", 1), ("images", 4), ("checks", 4)])  # every earlier picture is checked
        self.assertEqual(quote["maximum_cost"], "0")

    def test_versions_and_the_pictures_they_lack(self):
        test, project = self.ways_won()
        b1, b2 = self.frozen(test["id"])
        v1, v2 = self.with_versions(project, "scene")
        [person] = self.with_versions(project, "person", count=1)
        drafts = self.version_drafts(project, [b1, b2])
        self.assertEqual([(d["combination_id"]) for d in drafts], [v1, v1, v2, v2, person, person])
        self.make(drafts[0]["draft_id"])  # (v1, b1) only
        quote = self.element_quote(test["id"], count=2)
        scene = {c["id"]: c["elements"]["scene"] for c in self.read_ideas(project)["ideas"]["combinations"] if "scene" in c["elements"]}
        self.assertEqual(quote["versions"], [
            {"combination_id": v1, "value": scene[v1], "images": 1, "missing": 1, "missing_from": [b2]},
            {"combination_id": v2, "value": scene[v2], "images": 0, "missing": 2, "missing_from": [b1, b2]}])
        self.assertEqual([(s["step"], s["quantity"]) for s in quote["steps"]],
                         [("element_versions", 1), ("images", 2 * 2 + 3), ("checks", 2 * 2 + 3 + 1)])  # the made one is unchecked
        self.assertEqual([(s["step"], s["quantity"]) for s in self.element_quote(test["id"], count=0)["steps"]],
                         [("element_versions", 0), ("images", 3), ("checks", 4)])
        self.assertEqual([v["combination_id"] for v in self.element_quote(test["id"], element="person")["versions"]], [person])
        self.assertEqual(self.element_quote(test["id"], element="headline")["versions"], [])
        # A picture on the way counts as made from its original picture.
        self.submit(drafts[3]["draft_id"])  # (v2, b2)
        by_version = {v["combination_id"]: v for v in self.element_quote(test["id"], count=0)["versions"]}
        self.assertEqual((by_version[v2]["images"], by_version[v2]["missing_from"]), (1, [b1]))
        self.assertEqual([(s["step"], s["quantity"]) for s in self.element_quote(test["id"], count=0)["steps"]],
                         [("element_versions", 0), ("images", 2), ("checks", 4)])

    def test_a_corrected_version_picture_counts_for_its_original_picture(self):
        test, project = self.ways_won()
        b1, b2 = self.frozen(test["id"])
        v1, _ = self.with_versions(project, "scene")
        drafts = self.version_drafts(project, [b1, b2])
        before = {ad["asset_version_id"] for ad in self.read_ideas(project)["ads"]}
        self.make(drafts[0]["draft_id"])  # (v1, b1)
        [from_b1] = [ad["asset_version_id"] for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] not in before]
        self.make(drafts[1]["draft_id"])  # (v1, b2)

        def v1_now():
            return next((v["images"], v["missing_from"]) for v in self.element_quote(test["id"], count=0)["versions"]
                        if v["combination_id"] == v1)
        self.assertEqual(v1_now(), (2, []))
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{from_b1}/qc",
                                    json={"decision": "rejected", "reasons": ["unusable"], "note": ""},
                                    headers={"Idempotency-Key": new_id("k")})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(v1_now(), (1, [b1]))
        # The ideas page's correction of the rejected picture is made from it, so from b1 in the end: on its way and made.
        correction = self.feedback(project, asset_version_id=from_b1)
        self.submit(correction["draft_id"])
        self.assertEqual(v1_now(), (2, []))
        self.drain(job_types=IMAGE_JOBS)
        [corrected] = [ad for ad in self.read_ideas(project)["ads"] if ad["origin"] == "corrected"]
        self.assertEqual((corrected["combination_id"], corrected["source_asset_version_id"]), (v1, from_b1))
        self.assertEqual(v1_now(), (2, []))

    def test_original_pictures_of_words_the_ideas_no_longer_hold(self):
        test, project = self.ways_won(pictures=1)
        self.assertTrue(self.element_quote(test["id"])["available"])
        # A redraft keeps the combination ids: the original gets new words, its frozen picture still shows the old ones.
        self.edit_ideas(project, lambda doc: next(c for c in doc["combinations"] if c["id"] == "c1_1").update(
            headline="Charge at home overnight"))
        changed = self.element_quote(test["id"])
        self.unavailable(changed, "ideas_changed")
        self.assertEqual(changed["base_asset_version_ids"], self.frozen(test["id"]))
        self.assertEqual([s["step"] for s in changed["steps"]], ["element_versions", "images", "checks"])

    def test_a_rejected_original_picture_is_named_before_any_click(self):  # #334
        test, project = self.ways_won()
        bases = self.frozen(test["id"])
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{bases[0]}/qc",
                                    json={"decision": "rejected", "reasons": ["unusable"], "note": ""},
                                    headers={"Idempotency-Key": new_id("k")})
        self.assertEqual(response.status_code, 200, response.text)
        quote = self.element_quote(test["id"], count=2)
        self.unavailable(quote, "ads_not_passed")
        self.assertEqual(quote["base_asset_version_ids"], bases)
        self.assertEqual([s["step"] for s in quote["steps"]], ["element_versions", "images", "checks"])

    def test_an_original_of_more_pictures_than_versions_can_be_made_from_is_refused(self):  # #334
        test, project = self.claims_won({"a1": "20"})
        for n in range(ideas_contracts.MAX_BASE_PICTURES):  # five pictures of the original c1_1, all passed
            self.add_picture(project, "c1_1", colour=(90, 60, 30 + n))
        self.start_round(test["id"])
        plan = self.round_row(self.ladder(test["id"])["current_round_id"])["snapshot"]["plan"]
        [won] = [g["id"] for g in plan["groups"] if "c1_1" in g["combination_ids"]]
        [other] = [g["id"] for g in plan["groups"] if g["id"] != won]  # one ad spends what c1_1's five spend
        self.round_result(test["id"], {won: {"adds_to_cart": "20"}, other: {"spend_times": 5}})
        quote = self.element_quote(test["id"], count=2)
        self.unavailable(quote, "original_pictures_too_many")
        self.assertEqual(quote["base_asset_version_ids"], self.frozen(test["id"]))
        self.assertEqual(len(quote["base_asset_version_ids"]), ideas_contracts.MAX_BASE_PICTURES + 1)

    def test_why_elements_are_not_available(self):
        test, project = self.ways_won(pictures=1)
        self.assertTrue(self.element_quote(test["id"])["available"])

        def stuff(doc):  # 29 ads: two more do not fit
            for n in range(29 - len(doc["combinations"])):
                doc["combinations"].append({**deepcopy(doc["combinations"][0]), "id": f"c1_x{n}", "elements": {}})
        self.edit_ideas(project, stuff)
        full = self.element_quote(test["id"], count=2)
        self.unavailable(full, "ideas_full")
        self.assertEqual(full["base_asset_version_ids"], self.frozen(test["id"]))
        self.assertTrue(self.element_quote(test["id"], count=1)["available"])
        self.end_ladder(test["id"])
        ended = self.element_quote(test["id"])
        self.unavailable(ended, "ladder_ended")
        self.assertEqual((ended["claim_id"], ended["base_asset_version_ids"], ended["steps"]), (None, [], []))

    def test_the_latest_round_must_have_a_winning_way(self):
        test, _ = self.claims_won({"a1": "20"})  # the latest round compares claims
        self.unavailable(self.element_quote(test["id"]), "step_not_available")

    def test_without_a_winning_way_there_is_nothing_to_version(self):
        test, _ = self.ways_won(pictures=1, winner=False)
        quote = self.element_quote(test["id"])
        self.unavailable(quote, "step_not_available")
        self.assertEqual((quote["claim_id"], quote["base_asset_version_ids"], quote["versions"], quote["steps"]), (None, [], [], []))

    def test_a_missing_way_or_original_picture(self):
        test, project = self.ways_won(pictures=1)
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, project["id"]).state = "input"
        quote = self.element_quote(test["id"])
        self.unavailable(quote, "ideas_not_ready")
        self.assertEqual((quote["claim_id"], quote["versions"], quote["steps"]), ("a1", [], []))
        with tenant_session(self.context) as session:
            session.get(MarketingProjectRecord, project["id"]).state = "ready"
        self.edit_ideas(project, lambda doc: doc["combinations"].__setitem__(
            slice(None), [c for c in doc["combinations"] if c["id"] != "c1_1"]))
        gone = self.element_quote(test["id"])
        self.unavailable(gone, "ideas_not_ready")
        self.assertEqual((gone["base_asset_version_ids"], gone["steps"]), ([], []))

    def test_the_byok_maximum_adds_up_each_call(self):
        test, _ = self.ways_won("byok", pictures=1)
        quote = self.element_quote(test["id"], count=2)
        self.assertEqual((quote["available"], quote["unavailable_reason"], quote["execution_mode"]), (True, None, "byok"))
        planner = self.client.get("/api/v1/marketing/capabilities").json()["paid"]
        with tenant_session(self.context) as session:
            check = ai_qc.mode_capability(session, self.context, "byok")["unit_maximum"]
        image = first_batch.money(selection.maximum_unit_cost("openai", config.OPENAI_IMAGE_MODEL, "1K"))
        steps = {s["step"]: s for s in quote["steps"]}
        self.assertEqual([s["step"] for s in quote["steps"]], ["element_versions", "images", "checks"])
        self.assertEqual((steps["element_versions"]["unit_maximum"], steps["images"]["unit_maximum"],
                          steps["checks"]["unit_maximum"]),
                         (first_batch.money(Decimal(planner["maximum_cost"])), image, first_batch.money(Decimal(check))))
        self.assertEqual((steps["images"]["quantity"], quote["images_each"]), (2, 1))
        for step in steps.values():
            self.assertEqual(Decimal(step["maximum_cost"]), Decimal(step["unit_maximum"]) * step["quantity"])
        self.assertEqual(Decimal(quote["maximum_cost"]), sum(Decimal(s["maximum_cost"]) for s in steps.values()))
        self.assertGreater(Decimal(quote["maximum_cost"]), 0)
        with patch.object(config, "GENERATION_MAX_COSTS_JSON", "{}"):
            missing = self.element_quote(test["id"], count=2)
        self.unavailable(missing, "price_unavailable")
        self.assertEqual([s["step"] for s in missing["steps"]], ["element_versions", "images", "checks"])

    def test_elements_need_an_element(self):
        test, _ = self.ways_won(pictures=1)
        path = f"/api/v1/marketing/tests/{test['id']}/ladder/generation-quote"
        for query in ({"kind": "elements"}, {"kind": "expressions", "element": "scene"}):
            response = self.client.get(path, params=query)
            self.assertEqual(response.status_code, 422, response.text)
            self.assertIn("ladder_element_invalid", [e["code"] for e in response.json()["field_errors"]])
        self.assertEqual(self.client.get(path, params={"kind": "elements", "element": "promo"}).status_code, 422)
        plain = self.generation_quote(test["id"], kind="expressions")  # the new fields are empty
        self.assertEqual((plain["expression_id"], plain["element"], plain["base_asset_version_ids"], plain["versions"]),
                         (None, None, [], []))


class OriginalsHeldBackTests(WaysWon):
    """The elements round carries the original's pictures as the ways-of-telling round was frozen with them, so one that
    may not be exported stops that round and no new picture takes its place. The quote then sells nothing for it and
    names the pictures as starting the round does, and a paid start under an older quote is refused (#398)."""

    #: A paid drafting of versions of the winning way (c1_1), as the page asks for it.
    VERSIONS = {"kind": "element_versions", "angle_id": "a1", "expression_id": "e1_1", "element": "scene", "count": 2}
    CHANGED = "Charging can be scheduled for cheaper night hours from the Acme Charge app."

    def held_back(self, test_id, count=2) -> dict[str, list[str]]:
        """The quote is refused with the reason and the pictures the start of the round gives, and has no price.
        Each named picture's reasons."""
        quote, start = self.element_quote(test_id, count=count), self.round_quote(test_id, kind="elements", element="scene")
        self.unavailable(quote, "ads_not_exportable")
        self.assertEqual((start["available"], start["unavailable_reason"]), (False, "ads_not_exportable"))
        self.assertEqual(quote["not_exportable"], start["not_exportable"])
        return {ad["asset_version_id"]: [reason["code"] for reason in ad["reasons"]] for ad in quote["not_exportable"]}

    def statement(self, project, fact_id="f1") -> str:
        return next(fact["statement"] for fact in self.read_ideas(project)["understanding"]["facts"] if fact["id"] == fact_id)

    def paid_hash(self) -> str:
        return self.client.get("/api/v1/marketing/capabilities").json()["paid"]["quote_hash"]

    def previewed(self, draft_id) -> dict:
        """What the page sends to make a picture: its preview, confirmed with the draft's revision."""
        draft, preview = self.preview(draft_id)
        self.assertEqual(preview.status_code, 201, preview.text)
        return {"revision": draft["revision"], "json": {"preview_id": preview.json()["id"],
                                                        "preview_hash": preview.json()["preview_hash"]}}

    def submitted(self, confirmed, key=None):
        return self.client.post("/api/v1/generation/runs", headers=self.headers(confirmed["revision"], key), json=confirmed["json"])

    def test_a_changed_fact_takes_the_price_away_until_it_is_changed_back(self):
        test, project = self.ways_won("byok", pictures=1)
        before = self.element_quote(test["id"])
        self.assertEqual((before["available"], before["not_exportable"]), (True, []))
        self.assertGreater(Decimal(before["maximum_cost"]), 0)
        was = self.statement(project)
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        for count in (2, 0):  # new versions, and only the pictures of the versions there are
            self.assertEqual(self.held_back(test["id"], count),
                             {image: ["facts_changed", "check_outdated"] for image in self.frozen(test["id"])})
        self.edit_facts(project, self.set_fact("f1", statement=was))
        self.assertEqual(self.held_back(test["id"]), {image: ["facts_unverified"] for image in self.frozen(test["id"])})
        self.verify(project, fact_ids=["f1"])
        after = self.element_quote(test["id"])
        self.assertEqual((after["available"], after["maximum_cost"], after["not_exportable"]),
                         (True, before["maximum_cost"], []))

    def test_only_the_pictures_that_may_not_be_exported_are_named(self):
        test, _ = self.ways_won()
        first, second = self.frozen(test["id"])
        with tenant_session(self.context) as session:  # its check read other facts than the ones the ideas hold
            call = session.scalar(select(MarketingAIQCRecord).where(
                MarketingAIQCRecord.workspace_id == self.context.workspace_id,
                MarketingAIQCRecord.project_id.is_not(None), MarketingAIQCRecord.asset_version_id == second))
            read = deepcopy(call.input_json)
            for fact in read["understanding"]["facts"]:
                fact["statement"] += " (as it was)"
            call.input_json = read
        self.assertEqual(self.held_back(test["id"]), {second: ["check_outdated"]})
        self.assertEqual(self.element_quote(test["id"])["base_asset_version_ids"], [first, second])

    def test_an_older_quote_buys_no_new_versions(self):
        test, project = self.ways_won("byok", pictures=1)
        self.assertTrue(self.element_quote(test["id"])["available"])
        paid_hash = self.paid_hash()
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        written = self.written(test["id"], project["id"])
        refused = self.add(project, self.VERSIONS, expect=409, mode="byok", quote_hash=paid_hash)
        self.assertEqual((refused["code"], refused["params"]["ads"]),
                         ("ads_not_exportable", self.element_quote(test["id"])["not_exportable"]))
        self.assertEqual(self.written(test["id"], project["id"]), written)

    def test_a_rejected_original_picture_buys_no_new_versions(self):
        test, project = self.ways_won(pictures=1)
        self.pass_ads(project, "c1_1", decision="rejected")
        self.unavailable(self.element_quote(test["id"]), "ads_not_passed")
        refused = self.add(project, self.VERSIONS, expect=409)
        self.assertEqual((refused["code"], refused["params"]),
                         ("ads_not_passed", {"asset_version_ids": self.frozen(test["id"])}))

    def test_an_older_quote_buys_no_picture_of_a_version(self):
        test, project = self.ways_won(pictures=1)
        self.with_versions(project, "scene")
        [first, second] = self.version_drafts(project, self.frozen(test["id"]))
        key, bought, confirmed = new_id("k"), self.previewed(first["draft_id"]), self.previewed(second["draft_id"])
        run = self.submitted(bought, key)
        self.assertEqual(run.status_code, 202, run.text)
        self.drain(job_types=IMAGE_JOBS)
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        written = self.written(test["id"], project["id"])
        refused = self.submitted(confirmed)
        self.assertEqual((refused.status_code, refused.json()["code"], refused.json()["params"]["ads"]),
                         (422, "ads_not_exportable", self.element_quote(test["id"])["not_exportable"]))
        self.assertEqual(self.written(test["id"], project["id"]), written)
        # What was bought before is answered as it was, however often it is asked for.
        again = self.submitted(bought, key)
        self.assertEqual((again.status_code, again.json()), (202, run.json()))

    def test_a_picture_of_a_version_is_not_priced_either(self):
        test, project = self.ways_won(pictures=1)
        self.with_versions(project, "scene")
        [first, second] = self.version_drafts(project, self.frozen(test["id"]))
        self.previewed(first["draft_id"])
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        _, refused = self.preview(second["draft_id"])
        self.assertEqual((refused.status_code, refused.json()["code"], refused.json()["params"]["ads"]),
                         (422, "ads_not_exportable", self.element_quote(test["id"])["not_exportable"]))

    def test_a_drafting_already_paid_for_is_answered_as_it_was(self):
        test, project = self.ways_won(pictures=1)
        # Sent again as it was, with the revision it named then.
        sent = {"headers": self.headers(self.read_ideas(project)["revision"], new_id("k")),
                "json": {"kind": "ideas", "execution_mode": "mock", "quote_hash": "", "addition": self.VERSIONS}}
        call = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/planning", **sent)
        self.assertEqual(call.status_code, 202, call.text)
        self.drain(job_types=("marketing.plan",))
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        again = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/planning", **sent)
        self.assertEqual((again.status_code, again.json()["id"], again.json()["state"]), (202, call.json()["id"], "succeeded"))
        self.assertEqual(self.add(project, self.VERSIONS, expect=409)["code"], "ads_not_exportable")

    def test_only_versions_for_the_round_that_cannot_start_are_refused(self):
        test, project = self.ways_won(pictures=1)
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        self.assertEqual(self.add(project, self.VERSIONS, expect=409)["code"], "ads_not_exportable")
        self.add(project, {**self.VERSIONS, "expression_id": "e1_2"})  # not the way of telling that won
        self.drain(job_types=("marketing.plan",))
        self.end_ladder(test["id"])
        self.add(project, self.VERSIONS)

    def test_another_workspace_cannot_read_the_quote(self):
        test, project = self.ways_won(pictures=1)
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        self.use(self._make_context())
        theirs, missing = (self.element_quote(test_id, expect=404) for test_id in (test["id"], new_id("mp")))
        self.assertEqual((theirs["code"], theirs["detail"]), ("marketing_test_not_found", missing["detail"]))
        self.assertNotIn(self.CHANGED, json.dumps(theirs))
        drafted = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/planning", headers=self.headers(1),
                                   json={"kind": "ideas", "execution_mode": "mock", "quote_hash": "", "addition": self.VERSIONS})
        self.assertEqual(drafted.status_code, 404, drafted.text)

    def test_the_pictures_of_the_ways_of_telling_are_still_sold(self):
        """The ways-of-telling round carries the pictures that are passed now, not frozen ones: the ones a changed fact
        spoiled are rejected, and the ones this quote sells take their place."""
        test, project = self.claims_won({"a1": "20"})
        self.edit_facts(project, self.set_fact("f1", statement=self.CHANGED))
        stopped = self.round_quote(test["id"])
        self.assertEqual((stopped["unavailable_reason"], len(stopped["not_exportable"])), ("ads_not_exportable", 2))
        quote = self.generation_quote(test["id"], count=0)
        self.assertEqual((quote["available"], quote["not_exportable"], self.ways(quote)),
                         (True, [], {"c1_1": (0, 2), "c1_2": (0, 2)}))
        self.pass_ads(project, "c1_1", "c1_2", decision="rejected")
        self.make_expression_images(test["id"], count=0)
        after = self.round_quote(test["id"])
        self.assertEqual((after["available"], after["unavailable_reason"]), (True, None))


class OriginalPhotoTests(RenewalFixtures, WaysWon):
    def picture_with_a_photo(self, project, combination_id) -> str:
        """Another exportable, passed picture of ``combination_id``, made with the product's checked photo."""
        seen = {ad["asset_version_id"] for ad in self.read_ideas(project)["ads"]}
        self.make(self.drafts(project)[combination_id])
        self.start_checks(project, "mock")
        self.drain(job_types=("marketing.ai_qc",))
        self.decide(project, accept=[combination_id])
        [made] = [ad for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] not in seen]
        self.assertEqual((made["used_product_photo"], made["status"]), (True, "exportable"))
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{made['asset_version_id']}/qc",
                                    json={"decision": "passed", "reasons": [], "note": ""}, headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        return made["asset_version_id"]

    def test_an_expired_product_photo_takes_the_price_away_until_it_is_renewed(self):
        test, project = self.claims_won({"a1": "20"})
        photo = self.own_photo(project)
        checked = self.decide(project, photo_ids=[photo["photo_id"]])["photos"][0]
        with_photo = self.picture_with_a_photo(project, "c1_1")
        self.start_round(test["id"])
        plan = self.round_row(self.ladder(test["id"])["current_round_id"])["snapshot"]["plan"]
        [won] = [g["id"] for g in plan["groups"] if "c1_1" in g["combination_ids"]]
        [other] = [g["id"] for g in plan["groups"] if g["id"] != won]  # one ad spends what c1_1's two spend
        self.round_result(test["id"], {won: {"adds_to_cart": "20"}, other: {"spend_times": 2}})
        self.assertIn(with_photo, self.frozen(test["id"]))
        self.assertTrue(self.element_quote(test["id"])["available"])
        self.expire(checked["reference_version_id"])
        quote = self.element_quote(test["id"])
        self.unavailable(quote, "ads_not_exportable")
        self.assertEqual([(ad["asset_version_id"], ad["status"], self.reasons(ad)) for ad in quote["not_exportable"]],
                         [(with_photo, "needs_redo", ["photo_unavailable"])])
        # No revision changed, so only the start itself can tell that the quote is older.
        refused = self.add(project, OriginalsHeldBackTests.VERSIONS, expect=409)
        self.assertEqual((refused["code"], refused["params"]["ads"]), ("ads_not_exportable", quote["not_exportable"]))
        self.decide(project, photo_ids=[checked["photo_id"]])
        self.assertTrue(self.element_quote(test["id"])["available"])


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
