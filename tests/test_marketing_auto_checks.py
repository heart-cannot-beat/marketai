"""The automatic check of an image made after a cost confirmation (#381, ADR 0020 "补充").

First the check order: the append-only row that records what the user agreed to pay for one automatic check, so the
Worker can admit the check on that authority. Then the quote whose number includes the check, and the confirmation
that makes the image and leaves the order, over HTTP the way the page uses them. The ideas come from the Controlled Mock
planner on the fictional Acme Charge Home; paid images are admitted on a fake key and never sent.

Then the Worker's half: the real Worker loop makes the ordered images with a fake provider, admits each one's check on
its order alone and runs it with a fake vision model.
"""
import contextlib
import json
import logging
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import AsyncMock, patch

from sqlalchemy import event, func, select, update
from sqlalchemy.exc import IntegrityError

from app import config
from app.adapters.persistence import database
from app.adapters.persistence.database import platform_session, tenant_session
from app.adapters.persistence.models import (AssetVersionRecord, AuditEventRecord, GenerationRunRecord, JobRecord,
                                            OperationRecord, ReferenceObjectRecord, ResolutionPreviewRecord,
                                            WorkspaceRecord, new_id, utcnow)
from app.entitlements.cost_models import SpendGuardrailRecord, SpendReservationRecord
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.entitlements.models import EntitlementProjectionRecord
from app.generation.models import (ResolutionPreviewConfirmationRecord, RunItemAssetVersionBindingRecord,
                                   RunItemRecord)
from app.generation.qc import run_qc_with_blocking_failure
from app.marketing import ai_qc, auto_checks, ideas, ideas_checks
from app.marketing.ai_qc_models import MarketingAIQCRecord
from app.marketing.ideas_contracts import IdeasImageQuote, IdeasImageStarted
from app.marketing.models import MarketingImageCheckOrderRecord
from app.platform.tenancy import system_context
from app.providers.adapter import ProviderCallResult, ProviderDispatchError
from app.providers.router import get_provider
from tests.test_marketing_first_batch import FakeImages, RefusedImages, check_report
from tests.test_marketing_ideas import MarketingIdeasFixtures
from tests.test_marketing_ideas_checks import IMAGE_JOBS
from tests.test_marketing_ideas_generation import IdeasGenerationFixtures
from tests.test_marketing_ideas_photos import PhotoFixtures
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
        prices = {"openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.30", "2K": "0.60"}},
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


# --------------------------------------------------------------------------- the Worker admits the ordered checks


class UnansweredImages(FakeImages):
    """An image provider whose answer is lost: the call may have been charged, so the image is ``uncertain``."""

    async def execute(self, request):
        self.calls += 1
        raise TimeoutError("provider response missing")


class SecondImageRefused(FakeImages):
    async def execute(self, request):
        if self.calls == 1:
            self.calls += 1
            raise ProviderDispatchError("not_dispatched", "The fixture refuses.", error_code="credential_rejected")
        return await super().execute(request)


class ImagesCancelledMeanwhile(FakeImages):
    """The user cancels the run while the supplier is making its image, which comes out and is charged all the same."""

    def __init__(self, cancel):
        super().__init__()
        self.cancel = cancel

    async def execute(self, request):
        self.cancel()
        return await super().execute(request)


class AutoCheckFixtures(RevisionFixtures, ImageRunFixtures):
    def setUp(self):
        super().setUp()
        self.qc_complete = AsyncMock(side_effect=lambda provider, model, credential, inputs, images: check_report(inputs))

    def paid_project(self):
        self.paid_setup()
        return self.with_ideas()

    # -- the Worker --------------------------------------------------------------------------------

    def ordered(self, project, provider="openai", index=0, **extra):
        """Confirm one ad's images with their checks: the run it started, not made yet."""
        draft, preview = self.ad_preview(project, provider, index, **extra)
        started = self.confirmed_image(project, draft, preview)
        self.assertTrue(started["checked"])
        return started["generation_run_id"]

    def cancel(self, run_id):
        with tenant_session(self.context) as session:
            revision = session.get(GenerationRunRecord, run_id).revision
        response = self.client.post(f"/api/v1/generation/runs/{run_id}/cancel", headers=self.headers(revision))
        self.assertEqual(response.status_code, 200, response.text)

    def make_images(self, rounds=80):
        self.drain(rounds, job_types=IMAGE_JOBS)

    def admit(self):
        self.drain(job_types=(auto_checks.JOB_TYPE,))

    def again(self):
        """Run the admission Jobs once more, as after a Worker that died before it closed them."""
        with platform_session() as session:
            session.execute(update(JobRecord).where(
                JobRecord.workspace_id == self.context.workspace_id, JobRecord.type == auto_checks.JOB_TYPE)
                .values(state="queued", next_attempt_at=None))
        self.admit()

    # -- records -----------------------------------------------------------------------------------

    def admissions(self):
        """The state of each admission Job, oldest first."""
        with tenant_session(self.context) as session:
            return session.scalars(select(JobRecord.state).where(
                JobRecord.workspace_id == self.context.workspace_id, JobRecord.type == auto_checks.JOB_TYPE)
                .order_by(JobRecord.created_at)).all()

    def out(self, run_id):
        """The images of a run, in the order it made them."""
        with tenant_session(self.context) as session:
            return session.scalars(select(RunItemAssetVersionBindingRecord.asset_version_id)
                .join(RunItemRecord, RunItemRecord.id == RunItemAssetVersionBindingRecord.run_item_id)
                .where(RunItemRecord.generation_run_id == run_id).order_by(RunItemRecord.ordinal)).all()

    def items(self, run_id):
        with tenant_session(self.context) as session:
            return session.scalars(select(RunItemRecord.state).where(RunItemRecord.generation_run_id == run_id)
                                   .order_by(RunItemRecord.ordinal)).all()

    def events(self, project, event_type):
        with tenant_session(self.context) as session:
            return session.scalars(select(AuditEventRecord.details_json).where(
                AuditEventRecord.workspace_id == self.context.workspace_id, AuditEventRecord.resource_id == project["id"],
                AuditEventRecord.event_type == event_type).order_by(AuditEventRecord.created_at)).all()

    def skips(self, project):
        return self.events(project, "marketing.ideas_auto_check_skipped")

    def checked(self, project):
        """The image of every check of these ideas, as often as it was checked."""
        return sorted(call.asset_version_id for call in self.check_calls(project["id"]))

    def reservations(self):
        with tenant_session(self.context) as session:
            return [(str(row.maximum_budget_amount.normalize()), row.state) for row in session.scalars(
                select(SpendReservationRecord).where(SpendReservationRecord.workspace_id == self.context.workspace_id)
                .order_by(SpendReservationRecord.created_at)).all()]

    @contextlib.contextmanager
    def logged(self, name, level="ERROR"):
        """What a module of ours logs from ``level`` up while the block runs; Alembic's ``fileConfig`` disables its logger."""
        logger = logging.getLogger(name)
        with patch.object(logger, "disabled", False), self.assertLogs(logger, level) as records:
            yield records

    def expected(self, project):
        with tenant_session(self.context) as session:
            return auto_checks.expected(session, self.context, project["id"])

    def left_unchecked(self, project, run_id, code):
        """The image came out and was settled as ever; it has no check, nothing is held for one, and why is recorded."""
        [image], [order] = self.out(run_id), [o for o in self.orders() if o.generation_run_id == run_id]
        self.assertEqual(self.items(run_id), ["succeeded"])
        self.assertNotIn(image, self.checked(project))
        self.assertIn({"order_id": order.id, "code": code, "asset_version_id": image}, self.skips(project))
        self.assertEqual(self.admissions()[-1], "succeeded")
        with tenant_session(self.context) as session:
            self.assertEqual(session.scalars(select(SpendReservationRecord.state).join(
                RunItemRecord, RunItemRecord.id == SpendReservationRecord.run_item_id)
                .where(RunItemRecord.generation_run_id == run_id)).all(), ["settled"])


class AutoCheckTests(AutoCheckFixtures):
    def test_an_ordered_image_is_checked_once_when_made(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.make_images()
        self.assertEqual((self.admissions(), self.checked(project)), (["queued"], []))
        self.admit()
        [image], [order], [call] = self.out(run_id), self.orders(), self.check_calls(project["id"])
        self.assertEqual((call.asset_version_id, call.state, call.execution_mode, call.sequence, call.retry_of_id),
                         (image, "queued", "byok", 1, None))
        self.assertEqual(Decimal(call.maximum_cost), Decimal(order.unit_maximum))
        with tenant_session(self.context) as session:
            job, operation = session.get(JobRecord, call.job_id), session.get(OperationRecord, call.operation_id)
            self.assertEqual((job.type, job.state, job.max_attempts, job.initiator_id),
                             ("marketing.ai_qc", "queued", 1, self.context.initiator_id))
            self.assertEqual((operation.command_type, operation.state), ("marketing.ai_qc", "queued"))
            [reservation] = session.scalars(select(SpendReservationRecord).where(SpendReservationRecord.job_id == job.id)).all()
            self.assertEqual((reservation.operation_id, reservation.state, reservation.maximum_budget_amount),
                             (operation.id, "reserved", Decimal(order.unit_maximum)))
            [admission] = session.scalars(select(JobRecord).where(JobRecord.workspace_id == self.context.workspace_id,
                                                                  JobRecord.type == auto_checks.JOB_TYPE)).all()
            self.assertEqual((admission.state, admission.resource_type, admission.resource_id, admission.payload_json),
                             ("succeeded", "generation_run", run_id, {"order_id": order.id}))
        self.assertEqual(self.events(project, "marketing.ideas_checks_requested"),
                         [{"call_ids": [call.id], "execution_mode": "byok", "order_id": order.id, "maximum_cost": "0.10"}])
        reserved = self.reservations()
        self.again()
        self.assertEqual((self.admissions(), self.checked(project), self.reservations()), (["succeeded"], [image], reserved))
        self.assertEqual(self.skips(project), [])
        self.assert_stored_widths(self.context)

    def test_the_admission_runs_without_the_user(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        with patch.object(self, "client", None):  # the page is closed: nothing but the Worker runs
            self.drain()
        [call] = self.check_calls(project["id"])
        self.assertEqual((call.asset_version_id, call.state), (self.out(run_id)[0], "succeeded"))
        self.assertEqual(self.qc_complete.await_count, 1)

    def test_the_image_and_its_check_cost_no_more_than_the_button_said(self):
        project = self.paid_project()
        draft, preview = self.ad_preview(project)
        quote = self.quoted(project, preview)
        self.confirmed_image(project, draft, preview, quote)
        self.drain()
        self.assertEqual(self.reservations(), [("0.3", "settled"), ("0.1", "settled")])
        self.assertEqual(sum(Decimal(amount) for amount, _ in self.reservations()), Decimal(quote["maximum_cost"]))
        [ad] = self.read_ideas(project)["ads"]
        self.assertEqual((ad["check"]["state"], ad["check"]["source"]), ("succeeded", "ai_visual_suggestion"))

    def test_an_example_image_is_checked_for_free(self):
        project = self.with_ideas()
        run_id = self.ordered(project, "mock")
        self.drain()
        [call] = self.check_calls(project["id"])
        self.assertEqual((call.asset_version_id, call.execution_mode, call.state, call.maximum_cost),
                         (self.out(run_id)[0], "mock", "succeeded", "0"))
        self.qc_complete.assert_not_awaited()

    def test_an_order_already_made_is_honoured_with_the_switch_off(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        with patch.object(config, "PASS_IS_CHECK_ENABLED", False):
            self.drain()
        self.assertEqual(self.checked(project), self.out(run_id))

    def test_no_image_no_check(self):
        project = self.paid_project()
        for index, (name, images, state) in enumerate((("failed", RefusedImages(), "failed"),
                                                       ("uncertain", UnansweredImages(), "uncertain"),
                                                       ("cancelled", FakeImages(), "cancelled"))):
            with self.subTest(name):
                run_id, self.images = self.ordered(project, index=index), images
                if name == "cancelled":
                    with tenant_session(self.context) as session:
                        session.get(GenerationRunRecord, run_id).status = "cancelled"
                self.drain()
                self.assertEqual((self.items(run_id), self.out(run_id)), ([state], []))
        self.assertEqual((self.admissions(), self.check_calls(project["id"]), self.skips(project)), ([], [], []))
        self.assertEqual(self.reservations(), [("0.3", "released"), ("0.3", "uncertain"), ("0.3", "released")])

    def test_a_blocked_image_is_not_checked(self):
        """An image the checks made with it stopped is made again anyway: checking it would be money for nothing."""
        project = self.paid_project()
        run_id = self.ordered(project)
        with patch("app.generation.qc.run_qc", run_qc_with_blocking_failure):
            self.drain()
        self.assertEqual((self.items(run_id), len(self.out(run_id))), (["failed"], 1))
        self.assertEqual((self.admissions(), self.checked(project)), ([], []))
        self.assertEqual(self.reservations(), [("0.3", "settled")])

    def test_a_failed_check_is_not_sent_again(self):
        self.qc_complete = AsyncMock(return_value={"summary": "Everything passes", "findings": []})
        project = self.paid_project()
        self.ordered(project)
        self.drain()
        [failed] = self.check_calls(project["id"])
        self.assertEqual(failed.state, "failed")
        self.again()
        self.drain()
        self.assertEqual([call.id for call in self.check_calls(project["id"])], [failed.id])
        self.assertEqual(self.qc_complete.await_count, 1)
        self.assertEqual(self.skips(project), [], "the failed check is its own evidence")

    def test_images_come_out_one_by_one(self):
        project = self.paid_project()
        run_id = self.ordered(project, variants=2)
        self.make_images(rounds=1)
        [first] = self.out(run_id)
        self.admit()
        self.assertEqual((self.admissions(), self.checked(project)), (["succeeded"], [first]))
        self.make_images()
        self.assertEqual(self.admissions(), ["succeeded", "queued"])
        self.drain()
        self.assertEqual((self.admissions(), self.checked(project)), (["succeeded"] * 2, sorted(self.out(run_id))))
        self.assertEqual(len(self.out(run_id)), 2)

    def test_two_images_out_before_the_first_admission_are_checked_once_each(self):
        project = self.paid_project()
        run_id = self.ordered(project, variants=2)
        self.drain(job_types=IMAGE_JOBS)
        self.assertEqual(self.admissions(), ["queued", "queued"])
        self.drain()
        self.assertEqual(self.checked(project), sorted(self.out(run_id)))
        self.assertEqual((self.qc_complete.await_count, self.skips(project)), (2, []))

    def test_the_image_that_came_out_is_checked_when_another_did_not(self):
        self.images = SecondImageRefused()
        project = self.paid_project()
        run_id = self.ordered(project, variants=2)
        self.drain()
        self.assertEqual(sorted(self.items(run_id)), ["failed", "succeeded"])
        self.assertEqual((len(self.out(run_id)), self.checked(project)), (1, self.out(run_id)))
        self.assertEqual(self.admissions(), ["succeeded"], "the same image queues no second admission")

    def test_the_first_batch_s_own_images_are_checked_once_as_before(self):
        done = self.started_and_drained()
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(len(set(self.checked({"id": done["project_id"]}))), 6)
        self.assertEqual((len(self.check_calls(done["project_id"])), self.admissions()), (6, []))


class ImageToolOrderTests(AutoCheckFixtures):
    def test_a_paid_image_tool_is_quoted_and_checked_the_same_way(self):
        project = self.paid_project()
        self.ordered(project)
        self.drain()
        [source], [combination_id] = self.checked(project), self.ads(project)
        prepared = self.feedback(project, combination_id, note="", provider="openai", model=config.OPENAI_IMAGE_MODEL,
                                 image_tool=self.tool(project, combination_id))
        draft, preview = self.previewed(prepared["draft_id"])
        self.assertEqual((prepared["kind"], draft["format_config"]["image_size"]), ("image_tool", "2K"))
        quote = self.quoted(project, preview)
        self.assertEqual((quote["quantity"], quote["check_included"], quote["image_maximum_cost"], quote["check_maximum_cost"],
                          quote["maximum_cost"]), (1, True, "0.60", "0.1", "0.7"))
        started = self.confirmed_image(project, draft, preview, quote)
        self.assertTrue(started["checked"])
        order = self.orders()[-1]
        self.assertEqual((len(self.orders()), order.generation_run_id, order.quantity, order.unit_maximum, order.quote_hash),
                         (2, started["generation_run_id"], 1, "0.1", quote["quote_hash"]))
        self.drain()
        self.assertEqual(self.checked(project), sorted([source, *self.out(started["generation_run_id"])]))


class AutoCheckRefusalTests(AutoCheckFixtures):
    def test_key_gone_before_the_image_arrives(self):
        self.paid_setup()
        self.bind(OTHER_SUPPLIER)
        project = self.with_ideas()
        run_id = self.ordered(project, OTHER_SUPPLIER)
        self.revoke()
        self.drain()
        self.left_unchecked(project, run_id, "credential_required")
        self.assertEqual(len(self.reservations()), 1)

    def test_spend_limit_used_up_before_the_image_arrives(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.limits(rolling_24h_limit=Decimal("0.35"))  # the image (0.30) fits, its check (0.10) no longer does
        self.drain()
        self.left_unchecked(project, run_id, "budget_exceeded")

    def test_a_limit_only_the_reservation_sees_leaves_nothing_behind(self):
        """The limits are read again under their lock when the check is reserved: somebody else may have used the room."""
        project = self.paid_project()
        run_id = self.ordered(project)
        self.make_images()
        self.limits(rolling_24h_limit=Decimal("0.35"))
        before = self.written()
        with patch.object(ideas_checks, "check_budget"):
            self.admit()
        self.left_unchecked(project, run_id, "budget_exceeded")
        after = self.written()
        for table in ("jobs", "operation_records", "spend_reservations", "marketing_ai_qc_calls"):
            self.assertEqual(after[table], before[table], table)

    def test_a_workspace_that_may_not_pay_or_is_not_active_is_refused(self):
        project = self.paid_project()
        first, second = self.ordered(project), self.ordered(project, index=1)
        self.make_images(rounds=1)
        with tenant_session(self.context) as session:
            entitlement = session.get(EntitlementProjectionRecord, self.context.workspace_id)
            window = entitlement.issued_at, entitlement.valid_until
            entitlement.issued_at, entitlement.valid_until = [utcnow() - timedelta(minutes=m) for m in (2, 1)]
        self.admit()
        self.left_unchecked(project, first, "generation_not_entitled")
        with tenant_session(self.context) as session:
            entitlement = session.get(EntitlementProjectionRecord, self.context.workspace_id)
            entitlement.issued_at, entitlement.valid_until = window
        self.make_images()
        with platform_session() as session:
            session.get(WorkspaceRecord, self.context.workspace_id).lifecycle = "suspended"
        self.admit()
        self.left_unchecked(project, second, "workspace_inactive")

    def test_a_run_cancelled_while_its_image_is_made_gets_no_check(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.images = ImagesCancelledMeanwhile(lambda: self.cancel(run_id))
        self.drain()
        with tenant_session(self.context) as session:  # the image's arrival overwrites the status the cancel left
            self.assertEqual(session.get(GenerationRunRecord, run_id).status, "succeeded")
        self.left_unchecked(project, run_id, "run_cancelled")
        self.assertEqual((len(self.skips(project)), self.reservations()), (1, [("0.3", "settled")]))
        self.assertEqual(self.checks_quote(project, "byok")["asset_version_ids"], self.out(run_id), "theirs to start")

    def test_a_run_cancelled_after_the_admission_was_queued_gets_no_check(self):
        project = self.paid_project()
        run_id = self.ordered(project, variants=2)
        self.make_images(rounds=1)
        self.assertEqual(self.admissions(), ["queued"])
        self.cancel(run_id)
        self.drain()
        self.assertEqual((sorted(self.items(run_id)), self.admissions()), (["cancelled", "succeeded"], ["succeeded"]))
        self.assertEqual([(skip["asset_version_id"], skip["code"]) for skip in self.skips(project)],
                         [(self.out(run_id)[0], "run_cancelled")])
        self.assertEqual((self.checked(project), self.reservations()), ([], [("0.3", "settled"), ("0.3", "released")]))

    def test_a_dearer_check_is_not_admitted(self):
        project = self.paid_project()
        dearer, cheaper = self.ordered(project), self.ordered(project, index=1)
        self.make_images(rounds=1)
        with patch.dict("os.environ", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0.11"}), \
                self.logged("app.marketing.auto_checks", "WARNING") as logged:
            self.admit()
        self.left_unchecked(project, dearer, "check_price_raised")
        # An operator sees it too: a Worker priced above the API would refuse every ordered check.
        [record], [image], [order] = logged.records, self.out(dearer), [o for o in self.orders() if o.generation_run_id == dearer]
        self.assertEqual((record.workspace_id, record.order_id, record.asset_version_id, record.code),
                         (self.context.workspace_id, order.id, image, "check_price_raised"))
        self.assertEqual(record.getMessage(), f"marketing_auto_check_skipped: workspace={self.context.workspace_id}"
                                              f" order={order.id} asset_version={image} code=check_price_raised")
        self.make_images()
        with patch.dict("os.environ", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0.09"}):
            self.admit()
        [call] = self.check_calls(project["id"])
        self.assertEqual((call.asset_version_id, call.maximum_cost), (self.out(cheaper)[0], "0.09"))

    def test_never_more_checks_than_ordered(self):
        project = self.paid_project()
        run_id = self.ordered(project, variants=3)
        with tenant_session(self.context) as session:
            session.execute(update(MarketingImageCheckOrderRecord).values(quantity=2).where(
                MarketingImageCheckOrderRecord.generation_run_id == run_id))
        self.make_images(rounds=1)
        self.admit()
        self.make_images()
        self.admit()
        self.again()
        checked = self.checked(project)
        self.assertEqual((len(checked), len(set(checked))), (2, 2))
        [left] = set(self.out(run_id)) - set(checked)
        self.assertEqual({(skip["asset_version_id"], skip["code"]) for skip in self.skips(project)},
                         {(left, "check_order_used_up")})

    def test_an_image_that_cannot_be_sent_does_not_hold_back_the_other(self):
        project = self.paid_project()
        run_id = self.ordered(project, variants=3)
        self.make_images()
        lost = sorted(self.out(run_id))[1]  # decided between the two that can be sent
        with tenant_session(self.context) as session:
            session.execute(update(AssetVersionRecord).where(AssetVersionRecord.id == lost)
                            .values(committed_object_key=None, provider_attempt_id=None))  # its file is gone
        self.admit()
        self.assertEqual(self.checked(project), sorted(set(self.out(run_id)) - {lost}))
        self.assertEqual({(skip["asset_version_id"], skip["code"]) for skip in self.skips(project)},
                         {(lost, "output_unavailable")})

    def test_another_workspace_cannot_use_the_order(self):
        project = self.paid_project()
        self.ordered(project)
        self.make_images()
        [order], mine, before = self.orders(), self.context, self.written()
        self.context = self._make_context()
        self.paid_setup()
        nothing = self.written()
        auto_checks.run_admit(self.context, order.id)
        with tenant_session(self.context) as session:
            self.assertEqual(auto_checks.expected(session, self.context, project["id"]), set())
            self.assertIsNone(auto_checks.order_of(session, self.context, order.generation_run_id))
        self.assertEqual(self.written(), nothing)
        self.context = mine
        self.assertEqual(self.written(), before)

    def test_an_order_checks_only_ads_of_its_own_ideas(self):
        project, other = self.paid_project(), self.with_ideas()
        run_id = self.ordered(project)
        with tenant_session(self.context) as session:
            session.execute(update(MarketingImageCheckOrderRecord).values(project_id=other["id"]).where(
                MarketingImageCheckOrderRecord.generation_run_id == run_id))
        self.drain()
        self.assertEqual((self.checked(project), self.checked(other)), ([], []))
        self.assertEqual([skip["code"] for skip in self.skips(other)], ["nothing_to_check"])


class LostPhotoTests(PhotoFixtures, AutoCheckFixtures):
    def test_an_image_whose_product_photo_lost_its_rights_is_not_checked(self):
        project = self.checked_ads()
        before = self.checked(project)
        draft, preview = self.previewed(self.feedback(project, "c1_1")["draft_id"])
        run_id = self.confirmed_image(project, draft, preview)["generation_run_id"]
        self.make_images()
        [image] = self.out(run_id)
        photo = self.recipe_references(image)[0]["reference_object_id"]
        with tenant_session(self.context) as session:
            session.get(ReferenceObjectRecord, photo).state = "quarantined"
        self.admit()
        self.assertEqual((self.items(run_id), self.checked(project)), (["succeeded"], before))
        self.assertEqual([(skip["asset_version_id"], skip["code"]) for skip in self.skips(project)],
                         [(image, "product_reference_unavailable")])


class AutoCheckFaultTests(AutoCheckFixtures):
    """An error of ours is tried again and never touches the image."""

    def due(self):
        with platform_session() as session:  # the Worker's own retry comes due
            session.execute(update(JobRecord).where(JobRecord.workspace_id == self.context.workspace_id,
                                                    JobRecord.state == "retry_wait")
                            .values(next_attempt_at=utcnow() - timedelta(seconds=1)))

    def image(self, run_id):
        """Everything kept about the one image of a run."""
        with tenant_session(self.context) as session:
            version, run = session.get(AssetVersionRecord, self.out(run_id)[0]), session.get(GenerationRunRecord, run_id)
            return {column.key: getattr(record, column.key) for record in (version, run)
                    for column in record.__table__.columns}

    def test_a_fault_is_tried_again_and_changes_nothing_about_the_image(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.make_images()
        before = self.image(run_id)
        with patch.object(ideas_checks, "admit_for_order", side_effect=RuntimeError("database went away")), \
                self.logged("app.worker_runtime"):
            self.admit()
        self.assertEqual((self.admissions(), self.checked(project), self.skips(project)), (["retry_wait"], [], []))
        self.assertEqual((self.items(run_id), self.reservations()), (["succeeded"], [("0.3", "settled")]))
        self.assertEqual(self.image(run_id), before)
        self.assertEqual(self.expected(project), set(self.out(run_id)), "the check is still on its way")
        self.due()
        self.admit()
        self.assertEqual((self.admissions(), self.checked(project)), (["succeeded"], self.out(run_id)))

    def test_after_the_last_attempt_the_image_stays_without_a_check(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.make_images()
        before = self.image(run_id)
        with patch.object(ideas_checks, "admit_for_order", side_effect=RuntimeError("database went away")), \
                self.logged("app.worker_runtime") as logged:
            for _ in range(4):
                self.admit()
                self.due()
        self.assertEqual((len(logged.records), self.admissions()), (3, ["failed"]))
        self.assertEqual((self.checked(project), self.image(run_id), self.reservations()), ([], before, [("0.3", "settled")]))
        # Nothing is on its way any more, so the user is offered the check.
        self.assertEqual(self.expected(project), set())
        self.assertEqual(self.checks_quote(project, "byok")["asset_version_ids"], self.out(run_id))

    def test_a_fault_with_one_image_keeps_the_check_of_the_other(self):
        project = self.paid_project()
        run_id = self.ordered(project, variants=2)
        self.make_images()
        broken, fine = sorted(self.out(run_id))
        built = ai_qc.ideas_input

        def breaks(session, ctx, row, version, recipe, **kwargs):
            if version.id == broken:
                raise RuntimeError("unexpected")
            return built(session, ctx, row, version, recipe, **kwargs)
        with patch.object(ai_qc, "ideas_input", breaks), self.logged("app.worker_runtime"):
            self.admit()
        self.assertEqual(self.checked(project), [fine])
        self.due()
        self.admit()
        self.assertEqual((self.checked(project), set(self.admissions())), ([broken, fine], {"succeeded"}))

    def test_an_admission_that_cannot_be_queued_never_undoes_the_image(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        with patch.object(auto_checks, "enqueue_in_session", side_effect=RuntimeError("queue refused")), \
                self.logged("app.marketing.auto_checks"):
            self.drain()
        self.assertEqual((self.items(run_id), self.admissions()), (["succeeded"], []))
        self.assertEqual(self.reservations(), [("0.3", "settled")])
        with tenant_session(self.context) as session:
            run = session.get(GenerationRunRecord, run_id)
            self.assertEqual((run.status, session.get(OperationRecord, run.creation_operation_id).state),
                             ("succeeded", "succeeded"))


class OneCheckPerImageTests(AutoCheckFixtures):
    """The automatic check and the one the user starts: never two of one image (#381)."""

    def test_manual_and_automatic_do_not_check_twice(self):
        project = self.paid_project()
        waiting, plain = self.ordered(project), self.prepared(
            project, provider="openai", model=config.OPENAI_IMAGE_MODEL)["drafts"][1]["draft_id"]
        self.make_images()
        for name, ad in (("every ad", {}), ("that one ad", {"asset_version_id": self.out(waiting)[0]})):
            with self.subTest("the automatic one is on its way and nothing else is left", asked_for=name):
                quote = self.checks_quote(project, "byok", **ad)
                self.assertEqual((quote["available"], quote["unavailable_reason"], quote["quantity"], quote["maximum_cost"]),
                                 (False, "checks_in_progress", 0, "0.00"))
                refused = self.start_checks(project, "byok", expect=409, **ad)
                self.assertEqual((refused["code"], refused["params"]["reason"]), ("checks_unavailable", "checks_in_progress"))
                self.assertEqual(self.checked(project), [])
        with self.subTest("the automatic one is on its way: the user's covers the other image only"):
            self.make(plain)
            [unordered] = {ad["asset_version_id"] for ad in self.read_ideas(project)["ads"]} - set(self.out(waiting))
            quote = self.checks_quote(project, "byok")
            self.assertEqual((quote["available"], quote["asset_version_ids"]), (True, [unordered]))
            self.start_checks(project, "byok", quote_hash=quote["quote_hash"])
            self.assertEqual(self.checked(project), [unordered])
            self.admit()
            self.assertEqual(self.checked(project), sorted([unordered, *self.out(waiting)]))
        with self.subTest("the user's came first"):
            late = self.ordered(project, index=2)
            self.make_images()
            with patch.object(auto_checks, "expected", return_value=set()):  # as if asked before the image was stored
                self.start_checks(project, "byok")
            before = self.checked(project)
            self.assertIn(self.out(late)[0], before)
            self.admit()
            self.assertEqual((self.checked(project), self.skips(project)), (before, []))
        self.drain()
        self.assertEqual(self.qc_complete.await_count, 3)

    def test_a_check_refused_before_can_still_be_started_by_the_user(self):
        project = self.paid_project()
        run_id = self.ordered(project)
        self.make_images()
        with patch.dict("os.environ", {"MARKETAI_MARKETING_QC_MAX_COST_USD": "0.11"}):
            self.admit()
            self.assertEqual(self.checked(project), [])
            self.start_checks(project, "byok")
        self.again()
        self.assertEqual(self.checked(project), self.out(run_id))

    def test_expected_only_while_the_admission_has_not_ended(self):
        project, other = self.paid_project(), self.with_ideas()
        run_id = self.ordered(project)
        self.assertEqual(self.expected(project), set(), "no image yet")
        self.make_images()
        out = set(self.out(run_id))
        for state, waiting in (("queued", out), ("leased", out), ("running", out), ("retry_wait", out),
                               ("failed", set()), ("cancelled", set()), ("succeeded", set())):
            with self.subTest(state), platform_session() as session:
                session.execute(update(JobRecord).where(JobRecord.workspace_id == self.context.workspace_id,
                                                        JobRecord.type == auto_checks.JOB_TYPE).values(state=state))
                session.flush()
                self.assertEqual(auto_checks.expected(session, self.context, project["id"]), waiting)
                self.assertEqual(auto_checks.expected(session, self.context, other["id"]), set())
        self.again()
        with platform_session() as session:  # a check it has is not expected, even while its admission still runs
            session.execute(update(JobRecord).where(JobRecord.workspace_id == self.context.workspace_id,
                                                    JobRecord.type == auto_checks.JOB_TYPE).values(state="running"))
        self.assertEqual((self.checked(project), self.expected(project)), (list(out), set()))

    @contextlib.contextmanager
    def statements(self):
        """The queries sent while the block runs, without the savepoints around them."""
        sent = []

        def note(connection, cursor, statement, *rest):
            if "SAVEPOINT" not in statement:
                sent.append(statement)
        event.listen(database.engine, "before_cursor_execute", note)
        try:
            yield sent
        finally:
            event.remove(database.engine, "before_cursor_execute", note)

    def test_without_an_order_both_questions_are_one_lookup(self):
        project = self.with_ideas()
        draft, preview = self.ad_preview(project, "mock")
        run_id = self.submit(draft, preview).json()["generation_run_id"]
        self.make_images()
        with tenant_session(self.context) as session:
            run = session.get(GenerationRunRecord, run_id)
            with self.statements() as sent:
                auto_checks.notify(session, self.context, run)
            self.assertEqual(len(sent), 1, sent)
            with self.statements() as sent:
                self.assertEqual(auto_checks.expected(session, self.context, project["id"]), set())
            self.assertEqual(len(sent), 1, sent)
        self.assertEqual(self.admissions(), [])

    def test_images_without_an_order_are_left_alone(self):
        project = self.checked_ads()
        before = self.checked(project)
        self.crop(project, "c1_1")
        self.place(project, self.uploaded(project)[0], "c2_1")
        self.make(self.prepared(project)["drafts"][2]["draft_id"])  # the confirmation that never included a check
        self.drain()
        self.assertEqual(len(self.read_ideas(project)["ads"]), 9)
        self.assertEqual((self.checked(project), self.admissions(), self.skips(project)), (before, [], []))
        # They keep the check the user starts.
        self.assertEqual(self.checks_quote(project)["quantity"], 2)

    def test_an_edit_that_changes_nothing_keeps_the_check_it_has(self):
        """Its output is an image the ideas already have: the run succeeds with that one, which was checked before."""
        project = self.checked_ads()
        source, before = self.ads(project)["c1_1"]["asset_version_id"], self.checked(project)
        with tenant_session(self.context) as session:
            same = (self.blobs._root / session.get(AssetVersionRecord, source).committed_object_key).read_bytes()
        self.images.execute = AsyncMock(return_value=ProviderCallResult(same, "req-same", False))
        draft, preview = self.previewed(self.feedback(project, "c1_1")["draft_id"])
        run_id = self.confirmed_image(project, draft, preview)["generation_run_id"]
        self.drain()
        with tenant_session(self.context) as session:
            self.assertEqual(session.scalars(select(RunItemAssetVersionBindingRecord.kind)
                .join(RunItemRecord, RunItemRecord.id == RunItemAssetVersionBindingRecord.run_item_id)
                .where(RunItemRecord.generation_run_id == run_id)).all(), ["reused"])
        self.assertEqual((self.out(run_id), self.admissions()), ([source], ["succeeded"]))
        self.assertEqual((self.checked(project), self.skips(project)), (before, []))
