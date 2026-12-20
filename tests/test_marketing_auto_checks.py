"""The automatic check of an image made after a cost confirmation (#381, ADR 0020 "补充").

First the check order: the append-only row that records what the user agreed to pay for one automatic check, so the
Worker can admit the check on that authority. Then the quote whose number includes the check, and the confirmation
that makes the image and leaves the order, over HTTP the way the page uses them. The ideas come from the Controlled Mock
planner on the fictional Acme Charge Home; paid images are admitted on a fake key and never sent.
"""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError

from app import config
from app.adapters.persistence.database import platform_session, tenant_session
from app.adapters.persistence.models import (AssetVersionRecord, AuditEventRecord, GenerationRunRecord, JobRecord,
                                            OperationRecord, ResolutionPreviewRecord, WorkspaceRecord, new_id, utcnow)
from app.entitlements.cost_models import SpendGuardrailRecord, SpendReservationRecord
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.generation.models import ResolutionPreviewConfirmationRecord, RunItemRecord
from app.marketing import auto_checks, ideas
from app.marketing.ai_qc_models import MarketingAIQCRecord
from app.marketing.ideas_contracts import IdeasImageQuote, IdeasImageStarted
from app.marketing.models import MarketingImageCheckOrderRecord
from app.platform.tenancy import system_context
from app.providers.router import get_provider
from tests.test_marketing_ideas import MarketingIdeasFixtures
from tests.test_marketing_ideas_generation import IdeasGenerationFixtures
from tests.test_marketing_ideas_revisions import RevisionFixtures

ROOT = Path(__file__).resolve().parents[1]
REVISION, DOWN_REVISION = "zzzd381a1b2c3", "zzzc380a1b2c3"


class ImageCheckOrderTableTests(MarketingIdeasFixtures):
    def planted_run(self):
        """A project with one image, and the id of the run that made it."""
        with tenant_session(self.context) as session:
            project = ideas.create_ideas_project(session, self.context, product_id=self.product(),
                                                 source_text="Schedule charging from the Acme Charge app.",
                                                 market="United States", ad_language="en-US")
            project_id = project.id
        version_id = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            item_id = session.get(AssetVersionRecord, version_id).producing_run_item_id
            return project_id, session.get(RunItemRecord, item_id).generation_run_id

    @staticmethod
    def order(project_id, run_id, **overrides):
        fields = dict(id=new_id("mico"), workspace_id=None, project_id=project_id, generation_run_id=run_id,
                      execution_mode="byok", quantity=1, provider="openai", model="gpt-5.5-mini",
                      unit_maximum="0.10", maximum_cost="0.10", quote_hash="q" * 64, actor_id="u1",
                      created_at=utcnow())
        fields.update(overrides)
        return MarketingImageCheckOrderRecord(**fields)

    def add(self, session, project_id, run_id, **overrides):
        record = self.order(project_id, run_id, **overrides)
        record.workspace_id = self.context.workspace_id
        session.add(record)
        session.flush()
        return record

    def test_an_order_is_written_and_read_back(self):
        project_id, run_id = self.planted_run()
        with tenant_session(self.context) as session:
            self.add(session, project_id, run_id, quantity=3, unit_maximum="0.10", maximum_cost="0.30")
        with tenant_session(self.context) as session:
            row = session.scalars(select(MarketingImageCheckOrderRecord).where(
                MarketingImageCheckOrderRecord.generation_run_id == run_id)).one()
            self.assertEqual((row.project_id, row.quantity, row.unit_maximum, row.maximum_cost, row.execution_mode),
                             (project_id, 3, "0.10", "0.30", "byok"))

    def test_a_run_has_one_order(self):
        project_id, run_id = self.planted_run()
        with tenant_session(self.context) as session:
            self.add(session, project_id, run_id)
        with self.assertRaises(IntegrityError):
            with tenant_session(self.context) as session:
                self.add(session, project_id, run_id)

    def test_an_order_for_no_checks_is_refused(self):
        project_id, run_id = self.planted_run()
        with self.assertRaises(IntegrityError):
            with tenant_session(self.context) as session:
                self.add(session, project_id, run_id, quantity=0)


class ImageCheckOrderMigrationTests(unittest.TestCase):
    """Dropping the orders would lose what the user agreed to pay for: downgrade refuses while one exists."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="marketai-check-orders-migration-")
        self.addCleanup(self.temp.cleanup)
        self.database = f"{self.temp.name}/migration.db"
        self.environment = {**os.environ, "MARKETAI_DATABASE_URL": f"sqlite:///{self.database}",
                            "MARKETAI_DATA_DIR": f"{self.temp.name}/data"}
        upgraded = self.alembic("upgrade", "head")
        self.assertEqual(upgraded.returncode, 0, upgraded.stderr)

    def alembic(self, *arguments):
        return subprocess.run([sys.executable, "-m", "alembic", *arguments], cwd=ROOT, env=self.environment,
                              capture_output=True, text=True, check=False)

    def tables(self):
        with sqlite3.connect(self.database) as connection:
            return {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}

    def insert(self):
        # Raw sqlite3 leaves foreign keys off: only the guard under test matters.
        with sqlite3.connect(self.database) as connection:
            connection.execute(
                "INSERT INTO marketing_image_check_orders (id, workspace_id, project_id, generation_run_id,"
                " execution_mode, quantity, provider, model, unit_maximum, maximum_cost, quote_hash, actor_id,"
                " created_at) VALUES ('mico_1', 'ws_1', 'mp_1', 'gr_1', 'byok', 1, 'openai', 'gpt-5.5-mini',"
                " '0.10', '0.10', 'q', 'u1', '2026-12-21')")

    def test_downgrade_without_orders_drops_the_table(self):
        self.assertIn("marketing_image_check_orders", self.tables())
        downgraded = self.alembic("downgrade", DOWN_REVISION)
        self.assertEqual(downgraded.returncode, 0, downgraded.stderr)
        self.assertNotIn("marketing_image_check_orders", self.tables())

    def test_downgrade_refuses_while_an_order_exists(self):
        self.insert()
        downgraded = self.alembic("downgrade", DOWN_REVISION)
        self.assertNotEqual(downgraded.returncode, 0)
        self.assertIn("image check orders exist", downgraded.stderr)
        self.assertIn("marketing_image_check_orders", self.tables())


#: The deployment's image checks: OpenAI's, at most 0.10 each. An image is at most 0.30, whoever makes it.
CHECKS = {"MARKETAI_MARKETING_QC_PROVIDER": "openai", "MARKETAI_MARKETING_QC_MODEL": "vision-test",
          "MARKETAI_MARKETING_QC_MAX_COST_USD": "0.10"}
OTHER_SUPPLIER = "seedream"


class ImageRunFixtures(IdeasGenerationFixtures):
    def setUp(self):
        super().setUp()
        prices = {"openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.30"}},
                  OTHER_SUPPLIER: {get_provider(OTHER_SUPPLIER).default_model: {"1K": "0.30"}}}
        for patcher in (patch.object(config, "PASS_IS_CHECK_ENABLED", True), patch.dict("os.environ", CHECKS),
                        patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps(prices))):
            patcher.start()
            self.addCleanup(patcher.stop)

    # -- the Workspace -----------------------------------------------------------------------------

    def bind(self, provider):
        with tenant_session(self.context) as session:
            admin = CredentialAdmin(CredentialProtector.local_only())
            credential = admin.create(session, self.owner_ctx(self.context), credential_key=f"{provider}-key",
                                      provider=provider, plaintext=b"fixture-image-key")
            admin.bind(session, self.owner_ctx(self.context), binding_scope="generation", provider=provider,
                       credential_version_id=credential.credential_version_id)

    def revoke(self, credential_key="planning"):
        """Revoke a key; ``planning`` is the OpenAI key ``paid_setup`` saved."""
        with tenant_session(self.context) as session:
            CredentialAdmin(CredentialProtector.local_only()).revoke(session, self.owner_ctx(self.context),
                                                                    credential_key=credential_key, reason="test")

    def limits(self, **values):
        with tenant_session(self.context) as session:
            session.execute(update(SpendGuardrailRecord).where(
                SpendGuardrailRecord.workspace_id == self.context.workspace_id).values(**values))

    def without_a_key_for_checks(self):
        """Images can be made, on the other supplier's key; nothing can check them."""
        self.paid_setup()
        self.revoke()
        self.bind(OTHER_SUPPLIER)

    # -- the page ----------------------------------------------------------------------------------

    def ad_preview(self, project, provider="openai", index=0, **extra):
        """A preview of one ad's image, as the page has it when it asks for the quote: ``(draft, preview)``."""
        model = "mock-v1" if provider == "mock" else get_provider(provider).default_model
        return self.previewed(self.prepared(project, provider=provider, model=model, **extra)["drafts"][index]["draft_id"])

    def get_quote(self, project, preview_id):
        return self.client.get(f"/api/v1/marketing/ideas/{project['id']}/image-quotes/{preview_id}")

    def quoted(self, project, preview):
        response = self.get_quote(project, preview["id"])
        self.assertEqual(response.status_code, 200, response.text)
        IdeasImageQuote.model_validate(response.json())
        self.assertEqual(response.json()["preview_id"], preview["id"])
        return response.json()

    def confirm(self, project, draft, preview, quote_hash, key=None, headers=None):
        return self.client.post(f"/api/v1/marketing/ideas/{project['id']}/image-runs",
                                headers=self.headers(draft["revision"], key) if headers is None else headers,
                                json={"preview_id": preview["id"], "preview_hash": preview["preview_hash"],
                                      "quote_hash": quote_hash})

    def confirmed_image(self, project, draft, preview, quote=None, key=None):
        response = self.confirm(project, draft, preview, (quote or self.quoted(project, preview))["quote_hash"], key)
        self.assertEqual(response.status_code, 202, response.text)
        IdeasImageStarted.model_validate(response.json())
        return response.json()

    # -- records -----------------------------------------------------------------------------------

    def orders(self):
        with tenant_session(self.context) as session:
            rows = session.scalars(select(MarketingImageCheckOrderRecord).where(
                MarketingImageCheckOrderRecord.workspace_id == self.context.workspace_id)
                .order_by(MarketingImageCheckOrderRecord.created_at)).all()
            for row in rows:
                session.expunge(row)
            return rows

    def written(self):
        """How much of everything a confirmation could leave behind this Workspace has."""
        with tenant_session(self.context) as session:
            return {model.__tablename__: session.scalar(select(func.count()).select_from(model).where(
                        model.workspace_id == self.context.workspace_id))
                    for model in (MarketingImageCheckOrderRecord, GenerationRunRecord, RunItemRecord, JobRecord,
                                  OperationRecord, SpendReservationRecord, ResolutionPreviewConfirmationRecord,
                                  MarketingAIQCRecord, AuditEventRecord)}

    def refused(self, response, status, code):
        self.assertEqual((response.status_code, response.json()["code"]), (status, code), response.text)


class ImageQuoteTests(ImageRunFixtures):
    def test_the_quote_adds_one_check_per_image(self):
        self.paid_setup()
        project = self.with_ideas()
        _, preview = self.ad_preview(project)
        before = self.written()
        quote = self.quoted(project, preview)
        self.assertEqual((quote["quantity"], quote["image_maximum_cost"], quote["check_maximum_cost"], quote["maximum_cost"]),
                         (1, "0.30", "0.1", "0.4"))
        self.assertEqual(quote["image_maximum_cost"], preview["selection_maximum_cost"])
        self.assertEqual((quote["check_included"], quote["check_unavailable_reason"], quote["currency"]), (True, None, "USD"))
        # Only a reading: asking again gives the same number to confirm, and nothing was written.
        self.assertEqual(self.quoted(project, preview), quote)
        self.assertEqual(self.written(), before)

    def test_a_preview_of_several_images_is_quoted_a_check_for_each(self):
        self.paid_setup()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, variants=3)
        quote = self.quoted(project, preview)
        self.assertEqual((quote["quantity"], quote["image_maximum_cost"], quote["check_maximum_cost"], quote["maximum_cost"]),
                         (3, "0.90", "0.3", "1.2"))
        self.assertTrue(self.confirmed_image(project, draft, preview, quote)["checked"])
        [order] = self.orders()
        self.assertEqual((order.quantity, order.unit_maximum, order.maximum_cost), (3, "0.1", "0.3"))

    def test_no_key_for_checks_still_quotes_the_image(self):
        self.without_a_key_for_checks()
        project = self.with_ideas()
        _, preview = self.ad_preview(project, OTHER_SUPPLIER)
        quote = self.quoted(project, preview)
        self.assertEqual((quote["check_included"], quote["check_unavailable_reason"]), (False, "credential_required"))
        self.assertEqual((quote["image_maximum_cost"], quote["check_maximum_cost"]), ("0.30", "0"))
        self.assertEqual(Decimal(quote["maximum_cost"]), Decimal(quote["image_maximum_cost"]))

    def test_no_room_for_the_check_still_quotes_the_image(self):
        self.paid_setup()
        project = self.with_ideas()
        _, preview = self.ad_preview(project)
        day = {"rolling_24h_limit": Decimal("0.35")}  # fits the image (0.30), not the image and its check (0.40)
        call = {"rolling_24h_limit": Decimal("5"), "per_operation_limit": Decimal("0.05")}  # no single check (0.10) fits
        for name, limits in (("the day's total", day), ("one check", call)):
            with self.subTest(name):
                self.limits(**limits)
                quote = self.quoted(project, preview)
                self.assertEqual((quote["check_included"], quote["check_unavailable_reason"]), (False, "budget_exceeded"))
                self.assertEqual((quote["check_maximum_cost"], Decimal(quote["maximum_cost"])), ("0", Decimal("0.30")))

    def test_the_image_and_its_check_are_two_calls_for_the_per_call_limit(self):
        """Each fits the limit of one call and they are reserved separately, so their sum (0.40) may pass it."""
        self.paid_setup()
        self.limits(per_operation_limit=Decimal("0.35"))
        project = self.with_ideas()
        draft, preview = self.ad_preview(project)
        quote = self.quoted(project, preview)
        self.assertEqual((quote["check_included"], quote["maximum_cost"]), (True, "0.4"))
        self.assertTrue(self.confirmed_image(project, draft, preview, quote)["checked"])

    def test_a_preview_that_can_no_longer_be_submitted_is_still_quoted(self):
        """Whether it can be submitted is the submission's to say, with its own codes."""
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        quote = self.quoted(project, preview)
        self.confirmed_image(project, draft, preview, quote)
        self.assertEqual(self.quoted(project, preview), quote)


class ImageRunTests(ImageRunFixtures):
    def test_confirming_orders_the_check(self):
        self.paid_setup()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project)
        quote = self.quoted(project, preview)
        started = self.confirmed_image(project, draft, preview, quote)
        self.assertTrue(started["checked"])
        with tenant_session(self.context) as session:
            [run] = session.scalars(select(GenerationRunRecord).where(
                GenerationRunRecord.workspace_id == self.context.workspace_id)).all()
            self.assertEqual((run.id, run.creation_operation_id, run.execution_mode),
                             (started["generation_run_id"], started["operation_id"], "byok"))
            # The check's money is reserved when the check is admitted: here only the image's is (plan D6).
            [reservation] = session.scalars(select(SpendReservationRecord).where(
                SpendReservationRecord.workspace_id == self.context.workspace_id)).all()
            self.assertEqual(reservation.maximum_budget_amount, Decimal("0.30"))
        [order] = self.orders()
        self.assertEqual((order.project_id, order.generation_run_id, order.execution_mode, order.actor_id),
                         (project["id"], run.id, "byok", self.context.initiator_id))
        self.assertEqual((order.quantity, order.maximum_cost, order.quote_hash),
                         (quote["quantity"], quote["check_maximum_cost"], quote["quote_hash"]))
        self.assertEqual((order.provider, order.model, order.unit_maximum), ("openai", "vision-test", "0.1"))
        written = self.written()
        self.assertEqual(written[MarketingAIQCRecord.__tablename__], 0)
        with tenant_session(self.context) as session:
            self.assertNotIn("marketing.ai_qc", session.scalars(select(JobRecord.type).where(
                JobRecord.workspace_id == self.context.workspace_id)).all())
            [event] = session.scalars(select(AuditEventRecord).where(AuditEventRecord.resource_id == project["id"],
                AuditEventRecord.event_type == "marketing.image_check_ordered")).all()
            self.assertEqual(event.details_json, {"order_id": order.id, "generation_run_id": run.id, "quantity": 1,
                "maximum_cost": "0.1", "image_maximum_cost": "0.30", "quote_hash": quote["quote_hash"]})
        self.assert_stored_widths(self.context)

    def test_confirming_without_a_check_orders_nothing(self):
        self.without_a_key_for_checks()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, OTHER_SUPPLIER)
        started = self.confirmed_image(project, draft, preview)
        self.assertFalse(started["checked"])
        self.assertEqual(self.orders(), [])
        written = self.written()
        self.assertEqual((written["generation_runs"], written["spend_reservations"]), (1, 1))

    def test_an_example_image_gets_a_free_check(self):
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        quote = self.quoted(project, preview)
        self.assertEqual((quote["check_included"], quote["image_maximum_cost"], quote["check_maximum_cost"], quote["maximum_cost"]),
                         (True, "0", "0", "0"))
        self.assertTrue(self.confirmed_image(project, draft, preview, quote)["checked"])
        [order] = self.orders()
        self.assertEqual((order.execution_mode, order.provider, order.quantity, order.unit_maximum, order.maximum_cost),
                         ("mock", "mock", 1, "0", "0"))

    def test_a_changed_quote_is_refused(self):
        self.paid_setup()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project)
        quote, before = self.quoted(project, preview), self.written()

        def confirm_again():
            self.refused(self.confirm(project, draft, preview, quote["quote_hash"]), 409, "image_quote_changed")
            self.assertEqual(self.written(), before)
        for name, changed in (("price", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0.11"}),
                              ("who checks", {"MARKETAI_MARKETING_QC_MODEL": "vision-next"})):
            with self.subTest(name), patch.dict("os.environ", changed):
                confirm_again()
        with self.subTest("room"):
            self.limits(rolling_24h_limit=Decimal("0.35"))
            confirm_again()
            self.limits(rolling_24h_limit=Decimal("5"))
        with self.subTest("the quote of another preview"):
            other = self.quoted(project, self.ad_preview(project, index=1)[1])
            before = self.written()
            self.assertEqual(other["maximum_cost"], quote["maximum_cost"])
            self.refused(self.confirm(project, draft, preview, other["quote_hash"]), 409, "image_quote_changed")
            self.assertEqual(self.written(), before)
        with self.subTest("key"):
            self.revoke()
            before = self.written()
            confirm_again()

    def test_a_check_that_became_possible_is_not_added_to_what_was_confirmed(self):
        self.without_a_key_for_checks()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, OTHER_SUPPLIER)
        quote = self.quoted(project, preview)
        self.bind("openai")
        before = self.written()
        self.refused(self.confirm(project, draft, preview, quote["quote_hash"]), 409, "image_quote_changed")
        self.assertEqual(self.written(), before)

    def test_replaying_the_confirmation_makes_one_image(self):
        self.paid_setup()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project)
        quote, key = self.quoted(project, preview), "k" * 128  # the longest key the header takes
        started, after = self.confirmed_image(project, draft, preview, quote, key), self.written()
        self.assertEqual((after["generation_runs"], after["marketing_image_check_orders"]), (1, 1))
        # What the first one made is the answer, whatever changed since.
        self.revoke()
        with patch.dict("os.environ", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0.11"}), \
                patch.object(config, "PASS_IS_CHECK_ENABLED", False):
            after = self.written()
            self.assertEqual(self.confirmed_image(project, draft, preview, quote, key), started)
        self.assertEqual(self.written(), after)
        self.assertTrue(started["checked"])
        # The same key for another number is another request.
        self.refused(self.confirm(project, draft, preview, "0" * 64, key), 409, "idempotency_key_reused")

    def test_replaying_an_image_without_a_check_still_says_so(self):
        self.without_a_key_for_checks()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, OTHER_SUPPLIER)
        quote, key = self.quoted(project, preview), new_id("key")
        started = self.confirmed_image(project, draft, preview, quote, key)
        self.bind("openai")
        self.assertEqual(self.confirmed_image(project, draft, preview, quote, key), started)
        self.assertFalse(started["checked"])
        self.assertEqual(self.orders(), [])

    def test_the_submission_s_own_refusals_come_through(self):
        """The same status and code as ``submit_generation_run`` gives, and no order left behind."""
        self.paid_setup()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project)
        quote, before = self.quoted(project, preview), self.written()

        def both(status, code, draft=draft):
            for response in (self.confirm(project, draft, preview, quote["quote_hash"]), self.submit(draft, preview)):
                self.refused(response, status, code)
            self.assertEqual(self.written(), before)
        both(409, "stale_draft_revision", {**draft, "revision": draft["revision"] + 1})
        dearer = {"openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.31"}}}
        with patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps(dearer)):
            both(422, "preview_dependencies_changed")
        with tenant_session(self.context) as session:
            until = session.get(ResolutionPreviewRecord, preview["id"]).valid_until
            session.get(ResolutionPreviewRecord, preview["id"]).valid_until = utcnow() - timedelta(minutes=1)
        both(409, "preview_expired")
        with tenant_session(self.context) as session:
            session.get(ResolutionPreviewRecord, preview["id"]).valid_until = until
        started = self.confirmed_image(project, draft, preview, quote)
        before = self.written()
        both(409, "preview_already_submitted")
        self.assertEqual([order.generation_run_id for order in self.orders()], [started["generation_run_id"]])

    def test_an_order_that_cannot_be_written_leaves_no_image(self):
        self.paid_setup()
        project = self.with_ideas()
        draft, preview = self.ad_preview(project)
        self.confirmed_image(project, draft, preview)
        [first] = self.orders()
        draft, preview = self.ad_preview(project, index=1)
        quote, key, before = self.quoted(project, preview), new_id("key"), self.written()
        with patch.object(auto_checks, "new_id", return_value=first.id), self.assertRaises(IntegrityError):
            self.confirm(project, draft, preview, quote["quote_hash"], key)
        self.assertEqual(self.written(), before)
        # Nothing holds the key or the preview: the same request goes through once the order can be written.
        self.assertTrue(self.confirmed_image(project, draft, preview, quote, key)["checked"])
        self.assertEqual(len(self.orders()), 2)


class CorrectionImageTests(RevisionFixtures, ImageRunFixtures):
    def test_an_ad_made_again_on_the_user_s_note_is_quoted_and_checked_the_same_way(self):
        project = self.checked_ads()
        draft, preview = self.previewed(self.feedback(project, "c1_1")["draft_id"])
        quote = self.quoted(project, preview)
        self.assertEqual((quote["quantity"], quote["check_included"]), (1, True))
        started = self.confirmed_image(project, draft, preview, quote)
        self.assertTrue(started["checked"])
        self.assertEqual([order.generation_run_id for order in self.orders()], [started["generation_run_id"]])


class ImageRunAccessTests(ImageRunFixtures):
    def test_a_preview_of_other_ideas_is_not_found(self):
        project, other = self.with_ideas(), self.with_ideas()
        _, of_other = self.ad_preview(other, "mock")
        # An ad of a plan-first test, and an image of no marketing project at all.
        plan = self.confirmed()
        prepared = self.client.post(f"/api/v1/marketing/projects/{plan['id']}/generation-drafts",
                                    headers=self.headers(plan["revision"]), json={"provider": "mock", "model": "mock-v1"})
        self.assertEqual(prepared.status_code, 201, prepared.text)
        _, of_plan = self.previewed(prepared.json()["generation_draft_ids"][0])
        plain = self.client.post("/api/v1/generation/drafts", headers=self.headers(), json={
            "product_id": project["product_id"], "provider": "mock", "model": "mock-v1", "execution_mode": "mock",
            "selectors": {"prompt": "Acme Charge Home on a driveway wall"}, "combination_strategy": {"mode": "single"},
            "format_config": {"aspect_ratio": "4:5", "image_size": "1K", "variants": 1}})
        self.assertEqual(plain.status_code, 201, plain.text)
        _, of_nothing = self.previewed(plain.json()["id"])
        mine, self.context = self.context, self._make_context()
        _, of_another_workspace = self.ad_preview(self.with_ideas(), "mock")
        self.context = mine
        before = self.written()
        for name, preview in {"another project": of_other, "a plan-first test": of_plan, "no project": of_nothing,
                              "another Workspace": of_another_workspace,
                              "unknown": {"id": "rpv_missing", "preview_hash": "0" * 64}}.items():
            with self.subTest(name):
                self.refused(self.get_quote(project, preview["id"]), 404, "preview_not_found")
                self.refused(self.confirm(project, {"revision": 1}, preview, "0" * 64), 404, "preview_not_found")
        self.assertEqual(self.written(), before)

    def test_another_workspace_neither_quotes_nor_confirms(self):
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        quote, before, mine = self.quoted(project, preview), self.written(), self.context
        self.context = self._make_context()
        for response in (self.get_quote(project, preview["id"]), self.confirm(project, draft, preview, quote["quote_hash"])):
            self.refused(response, 404, "marketing_project_not_found")
        self.assertEqual(set(self.written().values()), {0})
        self.context = mine
        self.assertEqual(self.written(), before)

    def test_the_switch_off_refuses(self):
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        quote, before = self.quoted(project, preview), self.written()
        with patch.object(config, "PASS_IS_CHECK_ENABLED", False):
            for response in (self.get_quote(project, preview["id"]), self.confirm(project, draft, preview, quote["quote_hash"])):
                self.refused(response, 409, "pass_is_check_off")
        self.assertEqual(self.written(), before)

    def test_the_old_confirmation_orders_no_check(self):
        project = self.with_ideas()
        for index, on in enumerate((False, True)):
            with patch.object(config, "PASS_IS_CHECK_ENABLED", on):
                draft, preview = self.ad_preview(project, "mock", index=index)
                self.assertEqual(self.submit(draft, preview).status_code, 202)
        self.assertEqual(self.written()["generation_runs"], 2)
        self.assertEqual(self.orders(), [])

    def test_an_inactive_workspace_neither_quotes_nor_confirms(self):
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        quote, before = self.quoted(project, preview), self.written()
        with platform_session() as session:
            session.get(WorkspaceRecord, self.context.workspace_id).lifecycle = "suspended"
        for response in (self.get_quote(project, preview["id"]), self.confirm(project, draft, preview, quote["quote_hash"])):
            self.refused(response, 403, "workspace_inactive")
        self.assertEqual(self.written(), before)

    def test_only_a_member_agrees_to_a_cost(self):
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        quote, before, mine = self.quoted(project, preview), self.written(), self.context
        self.context = system_context(mine.workspace_id, initiator_id="worker_only")
        self.refused(self.confirm(project, draft, preview, quote["quote_hash"]), 403, "image_run_forbidden")
        self.context = mine
        self.assertEqual(self.written(), before)

    def test_a_confirmation_names_its_key_and_the_draft_s_revision(self):
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        quote, before, full = self.quoted(project, preview), self.written(), self.headers(draft["revision"])
        for missing, status in (("Idempotency-Key", 422), ("If-Match", 428)):
            headers = {name: value for name, value in full.items() if name != missing}
            response = self.confirm(project, draft, preview, quote["quote_hash"], headers=headers)
            self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(self.written(), before)
