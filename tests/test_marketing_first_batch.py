"""The ads-first first batch (#193): read, understand, draft the ideas and make the ads under one confirmed maximum.

Everything runs through the real endpoints and the real Worker loop, with a fake web page, a fake model
(the Controlled Mock fixtures, or a fake OpenAI answer for BYOK), a fake image provider and, for BYOK
checks (#197), a fake vision model: no paid call.
"""
import asyncio
import json
import unittest
from contextlib import ExitStack
from datetime import timedelta
from functools import partial
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from sqlalchemy import func, select, update

from app import config
from app.adapters.blob_store_local import LocalFileBlobStore
from app.adapters.persistence.database import platform_session, tenant_session
from app.adapters.persistence.models import (AuditEventRecord, GenerationRunRecord, JobRecord, LibraryEntryRecord,
                                            OperationRecord, ProductIntakeRecord, ProductRecord, new_id, utcnow)
from app.entitlements.cost_models import SpendReservationRecord
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.generation.models import RunItemRecord
from app.marketing import first_batch, ideas, service
from app.marketing.ai_qc_worker import execute_ai_qc
from app.marketing.ideas_contracts import FirstBatchDetail, FirstBatchPage, FirstBatchQuote, IdeasProjectDetail
from app.marketing.models import MarketingFirstBatchRecord, MarketingGenerationLinkRecord, MarketingProjectRecord, PlanningCallRecord
from app.marketing.planner import example_result, execute_planning
from app.platform import jobs
from app.products import intake_extraction as extraction
from app.products.intake_fetch import SafeFetcher
from app.providers.adapter import ProviderCallResult, ProviderDispatchError
from app.providers.base import reference_delivery_metadata
from app.providers.deferred import CollectFailed, CollectFinished, CollectPending, DeferredImageProvider, SubmittedCall
from app.providers.llm_mock import register_llm_mock_fixture
from app.worker_runtime import WorkerRuntime
from tests.support.image_models import RETIRED, offering
from tests.support.library_fixtures import png_bytes
from tests.support.queue_hygiene import cancel_workspace_jobs, quarantine_foreign_jobs
from tests.test_marketing_ideas_planning import PLANNING_ENV, IdeasPlanningFixtures

LINK = "https://acmecharge.example/products/home"
PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>Acme Charge Home</title>
<meta property="og:type" content="product">
<script type="application/ld+json">{"@type":"Product","name":"Acme Charge Home",
"description":"Wall charger for electric cars with app scheduling and load balancing."}</script>
</head><body><h1>Acme Charge Home</h1>
<p>Schedule charging from the Acme Charge app so the car charges overnight.</p>
<p>Load balancing keeps the home circuit from tripping while the car charges.</p>
<p>IP55 enclosure for outdoor installation in a driveway or carport.</p></body></html>"""
#: The Controlled Mock ideas, kept before a test patches ``ideas.example`` with a variation of them.
EXAMPLE = ideas.example
IMAGE_PRICES = json.dumps({"openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.05"}}})
#: The image checks' deployment settings for BYOK (#197).
QC_ENV = {"MARKETAI_MARKETING_QC_PROVIDER": "openai", "MARKETAI_MARKETING_QC_MODEL": "vision-test",
          "MARKETAI_MARKETING_QC_MAX_COST_USD": "0.05"}
#: What the web proxy accepts from each endpoint; a ``Location`` it does not declare makes the whole answer a 502.
POLICY = Path(__file__).resolve().parents[1] / "contracts" / "openapi" / "marketai-domain-v1-policy.json"


def check_report(inputs, **changes):
    """A faithful answer of the fake vision model to an ideas check: every check passes, the copy is
    rendered exactly as written. ``changes`` alters one finding (by check id) or the ``rendered_text``."""
    findings = [{"check_id": key, "status": "pass", "confidence": "high",
                 "visual_evidence": "The charger and the headline are clearly visible in the driveway scene.",
                 "rationale": "Matches the ad's claim, way of telling and copy.", "suggested_fix": "",
                 "fact_ids": inputs["evidence_fact_ids"][:1] if key == "facts_supported" else []}
                for key in inputs["required_checks"]]
    from app.marketing.ai_qc_contracts import FULL_TRANSCRIPTION_POLICIES
    rendered = {field: inputs["combination"][field] for field in ("headline", "body_copy")}
    if inputs.get("policy_version") in FULL_TRANSCRIPTION_POLICIES:
        rendered["other_text"] = []  # a v2 check (#265) also lists every other text; this image shows none
    answer = {"rendered_text": rendered, "summary": "The ad shows its claim clearly.", "findings": findings}
    for check_id, values in changes.items():
        if check_id == "rendered_text":
            answer["rendered_text"].update(values)
        else:
            next(f for f in findings if f["check_id"] == check_id).update(values)
    return answer


def card(variants=()):
    """The model's reading of the Acme Charge page (the intake's ``product_intake`` schema)."""
    def answer(request):
        if request.schema_name != extraction.SCHEMA_NAME:
            from app.providers.llm_mock import synthesize_from_schema
            return synthesize_from_schema(request.json_schema)
        return {
            "is_product": True, "name": "Acme Charge Home",
            "description": "Wall charger for electric cars with app scheduling and load balancing.",
            "model_variants": [{"label": label, "specs": [{"name": "Power", "value": label}], "appearance": [],
                                "image_ids": []} for label in variants],
            "specs": [{"name": "Enclosure", "value": "IP55"}],
            "selling_points": ["Schedule charging from the app", "Load balancing"],
            "audiences": [{"who": "Drivers with a home driveway", "why": "Charge overnight", "pain": "Public chargers queue"}],
            "visual_must_match": [{"type": "color", "description": "Matte black enclosure"}],
            "image_ranking": [{"image_id": f"img_{n}", "role": "main"} for n in range(1, len(request.images) + 1)],
        }
    return answer


def two_claims(inputs):
    """Ideas from material that supports only two buying claims: 2 claims x 2 ways = 4 ads."""
    drafted = EXAMPLE(inputs)
    drafted["angles"] = drafted["angles"][:2]
    drafted["combinations"] = [c for c in drafted["combinations"] if c["angle_id"] in ("a1", "a2")]
    return drafted


def one_claim(inputs):
    drafted = EXAMPLE(inputs)
    drafted["angles"] = drafted["angles"][:1]
    drafted["combinations"] = [c for c in drafted["combinations"] if c["angle_id"] == "a1"]
    return drafted


def repeated_mechanism(inputs):
    """A draft the application refuses: both ways of telling the first claim use the same picture."""
    drafted = EXAMPLE(inputs)
    first = drafted["angles"][0]["expressions"]
    first[1]["visual_mechanism"] = first[0]["visual_mechanism"]
    return drafted


def no_situations(inputs):
    """An understanding the application refuses for a reason other than its facts: it names no situation."""
    drafted = example_result("understanding", inputs)
    drafted["situations"] = []
    return drafted


def spliced_quote(inputs):
    """An understanding whose second fact quotes two passages of the source that are not next to each other,
    as one. A new opening sets that fact aside as a claim without a source (#297); it was refused (#267)."""
    drafted = example_result("understanding", inputs)
    source = inputs["source_text"]
    quote = source[:24] + " " + source[-24:]
    assert quote not in source
    drafted["facts"].append({"id": "f2", "statement": quote, "source_quote": quote, "confirmation": "unconfirmed"})
    return drafted


def period_added(inputs):
    """An understanding whose second fact copies a passage the source runs straight on from, and ends it
    with a period the source does not have there (#293)."""
    drafted = example_result("understanding", inputs)
    source = inputs["source_text"]
    passage = source[:24].rstrip()
    assert passage in source and f"{passage}." not in source
    drafted["facts"].append({"id": "f2", "statement": passage, "source_quote": f"{passage}.",
                             "confirmation": "unconfirmed"})
    return drafted


def understandings(*answers):
    """``planner.example_result`` answering each drafting of the understanding with the next of ``answers``."""
    queue = list(answers)

    def answer(kind, inputs):
        if kind == "understanding" and queue:
            return queue.pop(0)(inputs)
        return example_result(kind, inputs)
    return answer


class FakeWeb:
    def __init__(self):
        self.routes = {("acmecharge.example", "/products/home"): httpx.Response(
            200, headers={"content-type": "text/html; charset=utf-8"}, text=PAGE)}
        self.requests = []

    def handler(self, request):
        self.requests.append(request)
        return self.routes.get((request.headers.get("host", ""), request.url.path)) or httpx.Response(404)

    async def resolve(self, host, port):
        if host != "acmecharge.example":
            raise OSError("NXDOMAIN")
        return ["93.184.216.34"]

    def fetcher(self):
        return SafeFetcher(resolver=self.resolve, transport=httpx.MockTransport(self.handler))


class FakeImages:
    """The image provider: answers at once with a picture, never a network call."""
    models = ["mock-v1", *config.OPENAI_IMAGE_MODELS]

    def __init__(self):
        self.calls = 0

    async def execute(self, request):
        self.calls += 1
        return ProviderCallResult(png_bytes(colour=(12, 34, 56 + self.calls % 100)), f"req-{self.calls}", False)


class RefusedImages(FakeImages):
    """An image provider that refuses the key for images, as OpenAI does for an organisation not verified for
    its image models: a 403 before anything is made (``credential_rejected``)."""

    async def execute(self, request):
        self.calls += 1
        raise ProviderDispatchError("not_dispatched", "OpenAI 403: organization must be verified",
                                    error_code="credential_rejected")


class DeferredImages(DeferredImageProvider):
    """A platform that accepts every image and delivers it later: the images named in ``hold`` (by the order they
    were accepted) stay waiting until they are released; the others are ready at the first look. ``failing`` ones
    are answered "failed" by the platform."""
    name = "fake"
    label = "Fake platform"
    models = ["mock-v1", *config.OPENAI_IMAGE_MODELS]
    single_wait_seconds = 0.5
    total_wait_seconds = 600.0

    def __init__(self, hold=(), failing=()):
        self.hold, self.failing = set(hold), set(failing)
        self.calls = 0

    async def submit(self, request):
        self.calls += 1
        return SubmittedCall(request_id=f"deferred-{self.calls}", handle={"n": self.calls},
                             metadata=reference_delivery_metadata(request.reference_inputs))

    async def collect(self, handle, credential):
        n = handle["n"]
        if n in self.hold:
            return CollectPending(5)
        if n in self.failing:
            return CollectFailed(code="fake_moderation", said="The fixture refuses.", charge="none",
                                 reported={"model": None, "outputs": 0, "charge": None})
        return CollectFinished(png_bytes(colour=(12, 34, 56 + n % 100)), {"model": None, "outputs": 1, "charge": None})


class OpenAIRefuses(FakeImages):
    """The real OpenAI image adapter, answered by a fake OpenAI that refuses every image (#309)."""

    def __init__(self, status, error):
        super().__init__()
        self.status, self.error = status, error

    def answer(self, request):
        return httpx.Response(self.status, json={"error": {"message": "The fixture refuses.", "param": None, **self.error}},
                              headers={"x-request-id": f"req_fixture_{self.calls}"})

    async def execute(self, request):
        from app.providers.openai_img import OpenAIImageProvider
        self.calls += 1
        client = httpx.AsyncClient
        with patch("httpx.AsyncClient", side_effect=lambda **kw: client(transport=httpx.MockTransport(self.answer), **kw)):
            return await OpenAIImageProvider().execute(request)


class FirstBatchFixtures(IdeasPlanningFixtures):
    def setUp(self):
        super().setUp()
        self.addCleanup(cancel_workspace_jobs, self.context.workspace_id)
        self.web = FakeWeb()
        self.images = FakeImages()
        self.blobs = LocalFileBlobStore(root=config.DATA_DIR / new_id("blobs"), public_base_url="http://localhost:9000",
                                        signing_secret=b"test-only")
        self.llm_client = None
        self.complete = None
        self.qc_complete = None
        self.reading(card())
        self.addCleanup(register_llm_mock_fixture, extraction.SEMANTIC, extraction._mock_product_intake)

    def reading(self, answer):
        register_llm_mock_fixture(extraction.SEMANTIC, answer)

    # -- endpoints -------------------------------------------------------------------------------

    def quote(self, mode="mock"):
        response = self.client.get(f"/api/v1/marketing/first-batch-quote?execution_mode={mode}")
        self.assertEqual(response.status_code, 200, response.text)
        return FirstBatchQuote.model_validate(response.json()).model_dump(mode="json")

    def start(self, mode="mock", key=None, quote_hash=None, expect=201, **body):
        payload = {"url": LINK, "market": "United States", "ad_language": "en-US", "execution_mode": mode,
                   "quote_hash": quote_hash or self.quote(mode)["quote_hash"], **body}
        response = self.client.post("/api/v1/marketing/first-batch", json=payload, headers=self.headers(key=key))
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def batch(self, batch_id, expect=200):
        response = self.client.get(f"/api/v1/marketing/first-batch/{batch_id}")
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            FirstBatchDetail.model_validate(response.json())
        return response.json()

    def without_product(self, expect=200):
        response = self.client.get("/api/v1/marketing/first-batch")
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 200:
            FirstBatchPage.model_validate(response.json())
        return response.json()

    def resume(self, batch, expect=200, key=None, **body):
        current = self.batch(batch["id"])
        payload = {"quote_hash": (current["resume"] or {}).get("quote_hash", "0" * 64), **body}
        response = self.client.post(f"/api/v1/marketing/first-batch/{batch['id']}/resume", json=payload,
                                    headers=self.headers(key=key))
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    # -- the Worker ------------------------------------------------------------------------------

    def drain(self, rounds=80, job_types=None):
        """Run the Worker until nothing is left, with the fake page, model and image provider."""
        quarantine_foreign_jobs(self.context.workspace_id)
        runtime = WorkerRuntime(owner=f"first-batch-{uuid4().hex[:6]}")
        runtime.blob_store = self.blobs
        runtime._intake_fetcher = self.web.fetcher()
        if self.llm_client is not None:
            runtime._llm_chat_client = self.llm_client
        with ExitStack() as stack:
            stack.enter_context(patch("app.generation.paid_execution.get_provider", return_value=self.images))
            if self.complete is not None:
                complete = self.complete

                async def paid_planning(runtime_self, job):
                    jobs.mark_running(job.context, job.id, runtime_self.owner)
                    await execute_planning(job.context, str(job.payload["call_id"]), complete=complete)
                    jobs.succeed(job.context, job.id, runtime_self.owner)
                stack.enter_context(patch.object(WorkerRuntime, "_marketing_plan", paid_planning))
            if self.qc_complete is not None:
                qc_complete = self.qc_complete

                async def paid_check(runtime_self, job):
                    jobs.mark_running(job.context, job.id, runtime_self.owner)
                    await execute_ai_qc(job.context, str(job.payload["call_id"]), runtime_self.blob_store,
                                        complete=qc_complete)
                    jobs.succeed(job.context, job.id, runtime_self.owner)
                stack.enter_context(patch.object(WorkerRuntime, "_marketing_ai_qc", paid_check))
            for _ in range(rounds):
                if not asyncio.run(runtime.run_once(job_types=job_types)):
                    break

    def started_and_drained(self, mode="mock", **body):
        batch = self.start(mode, **body)
        self.drain()
        return self.batch(batch["id"])

    # -- records ---------------------------------------------------------------------------------

    def count(self, model, **filters):
        with tenant_session(self.context) as session:
            query = select(func.count()).select_from(model).where(model.workspace_id == self.context.workspace_id)
            for name, value in filters.items():
                query = query.where(getattr(model, name) == value)
            return session.scalar(query)

    def calls(self, project_id):
        with tenant_session(self.context) as session:
            rows = session.scalars(select(PlanningCallRecord).where(PlanningCallRecord.project_id == project_id)
                                   .order_by(PlanningCallRecord.created_at, PlanningCallRecord.id)).all()
            for row in rows:
                session.expunge(row)
            return rows

    def record(self, batch_id):
        with tenant_session(self.context) as session:
            row = session.get(MarketingFirstBatchRecord, batch_id)
            session.expunge(row)
            return row

    def runs(self):
        return self.count(GenerationRunRecord)

    def advance_again(self, batch_id):
        """The same advance Job running once more, as after a duplicate notification."""
        first_batch.run_advance(self.context, batch_id)

    # -- BYOK ------------------------------------------------------------------------------------

    def byok(self, planning=None):
        """An OpenAI key, a spend limit, a priced image model and image checks; every answer comes from a fake model."""
        self.paid_setup()
        # The whole batch is about $1.05 with both extra draftings (#267); the planning fixture allows $1 per operation.
        from app.entitlements.cost_models import SpendGuardrailRecord
        with tenant_session(self.context) as session:
            session.execute(update(SpendGuardrailRecord).where(SpendGuardrailRecord.workspace_id == self.context.workspace_id)
                            .values(per_operation_limit=Decimal("2")))
        for name, value in {**PLANNING_ENV, **QC_ENV}.items():
            patcher = patch.dict("os.environ", {name: value})
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.object(config, "GENERATION_MAX_COSTS_JSON", IMAGE_PRICES)
        patcher.start()
        self.addCleanup(patcher.stop)
        answer = card()(SimpleNamespace(images=(), schema_name=extraction.SCHEMA_NAME, json_schema={}))
        self.openai_answers = []

        def openai(request):
            self.openai_answers.append(request)
            return httpx.Response(200, json={
                "id": "chatcmpl-first-batch", "model": "gpt-6-luna",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": json.dumps(answer)},
                             "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 900, "completion_tokens": 300}})
        from app.entitlements.credential_protector import LocalKmsAdapter
        from app.providers.dispatch import ExternalCallCoordinator
        from app.providers.llm_chat import LlmChatClient
        from app.providers.llm_mock import MockLlmChatAdapter
        from app.providers.openai_chat import OpenAIChatAdapter
        self.llm_client = LlmChatClient(
            coordinator=ExternalCallCoordinator(tenant_session), session_factory=tenant_session,
            protector=LocalKmsAdapter.local_only(),
            adapters={"openai": OpenAIChatAdapter(base_url="https://openai.test/v1", timeout=5,
                                                  transport=httpx.MockTransport(openai)),
                      "mock": MockLlmChatAdapter()},
            blob_store=self.blobs)
        self.planning_answers = list(planning or [])
        self.understanding_answers = []
        self.planning_requests = []

        async def complete(provider, model, credential, system, user):
            self.planning_requests.append((system, user))
            inputs = json.loads(user)
            if "expression_catalog" in inputs:  # drafting the ideas
                draft = self.planning_answers.pop(0) if self.planning_answers else EXAMPLE
                return json.dumps(draft(inputs))
            draft = self.understanding_answers.pop(0) if self.understanding_answers else partial(example_result, "understanding")
            return json.dumps(draft(inputs))
        self.complete = AsyncMock(side_effect=complete)
        self.qc_complete = AsyncMock(side_effect=lambda provider, model, credential, inputs, images: check_report(inputs))

    def reserved(self, batch):
        """Every reservation the batch's steps hold or held, by maximum."""
        with tenant_session(self.context) as session:
            return sum((r.maximum_budget_amount for r in session.scalars(select(SpendReservationRecord).where(
                SpendReservationRecord.workspace_id == self.context.workspace_id)).all()), Decimal("0"))




def drafts(*answers):
    """``ideas.example`` answering each drafting of the ideas with the next of ``answers``."""
    queue = list(answers)
    return lambda inputs: (queue.pop(0) if queue else EXAMPLE)(inputs)


class FirstBatchFlowTests(FirstBatchFixtures):
    def test_advancing_reaches_done_with_six_drafts(self):
        batch = self.start()
        self.assertEqual((batch["state"], batch["project_id"], batch["product_id"]), ("reading", None, None))
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertFalse(done["needs_attention"])
        self.assertEqual(done["ads_planned"], 6)
        project = self.read_ideas({"id": done["project_id"]})
        IdeasProjectDetail.model_validate(project)
        self.assertEqual(len(project["ideas"]["angles"]), 3)
        self.assertEqual(len(project["ads"]), 6)
        self.assertEqual(project["pending"], [])
        self.assertEqual(project["first_batch"], {"id": batch["id"], "state": "done", "needs_attention": False,
                                                  "reason": None})
        # One generation draft and one run per ad; nothing was confirmed along the way.
        self.assertEqual(self.count(MarketingGenerationLinkRecord, project_id=done["project_id"]), 6)
        self.assertEqual(self.runs(), 6)
        self.assertTrue(all(f["confirmation"] == "unconfirmed" for f in project["understanding"]["facts"]))
        self.assertEqual([c.kind for c in self.calls(done["project_id"])], ["understanding", "ideas"])
        with tenant_session(self.context) as session:
            self.assertEqual(session.get(OperationRecord, done["operation_id"]).state, "succeeded")

    def test_starting_sends_a_location_only_when_the_web_proxy_declares_one(self):
        # The proxy refuses an undeclared Location with a 502 (#216): the page then says the start failed
        # although the batch exists and its maximum is confirmed.
        declared = json.loads(POLICY.read_text())["start_marketing_first_batch"].get("locationShapes", {})
        response = self.client.post("/api/v1/marketing/first-batch", headers=self.headers(), json={
            "url": LINK, "market": "United States", "ad_language": "en-US", "execution_mode": "mock",
            "quote_hash": self.quote()["quote_hash"]})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual("location" in response.headers, "201" in declared)

    def test_the_reading_becomes_an_unpublished_product_draft_and_the_ideas_source(self):
        done = self.started_and_drained()
        with tenant_session(self.context) as session:
            product = session.get(ProductRecord, done["product_id"])
            entry = session.get(LibraryEntryRecord, product.product_profile_entry_id)
            self.assertIsNone(entry.current_version_id, "the product draft is not published")
            self.assertEqual((entry.display_name, product.name), ("Acme Charge Home", "Acme Charge Home"))
            from app.adapters.persistence.models import LibraryDraftRecord
            draft = session.scalar(select(LibraryDraftRecord).where(LibraryDraftRecord.entry_id == entry.id))
            self.assertEqual(draft.content_json["source_url"], LINK)
            self.assertTrue(draft.content_json["must_match"])
            self.assertFalse(any(item["confirmed"] for item in draft.content_json["must_match"]))
            row = session.get(MarketingProjectRecord, done["project_id"])
            self.assertEqual((row.flow, row.product_id, row.market, row.ad_language),
                             ("ads_first", done["product_id"], "United States", "en-US"))
            self.assertIn("Schedule charging from the Acme Charge app", row.source_text)

    def test_two_claims_make_four_ads_and_finish(self):
        with patch("app.marketing.ideas.example", side_effect=two_claims):
            done = self.started_and_drained()
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(done["ads_planned"], 4)
        project = self.read_ideas({"id": done["project_id"]})
        self.assertEqual((len(project["ideas"]["angles"]), len(project["ads"])), (2, 4))
        self.assertEqual(self.runs(), 4)

    def test_the_same_advance_twice_adds_no_call_and_no_run(self):
        batch = self.start()
        self.drain(job_types=("products.intake", "marketing.first_batch"))
        current = self.batch(batch["id"])
        self.assertEqual(current["state"], "understanding")
        calls, steps = self.calls(current["project_id"]), self.record(batch["id"]).progress_json["steps"]
        for _ in range(3):
            self.advance_again(batch["id"])
        self.assertEqual(len(self.calls(current["project_id"])), len(calls))
        self.assertEqual(self.record(batch["id"]).progress_json["steps"], steps)
        self.drain(job_types=("marketing.plan", "marketing.first_batch"))
        self.assertEqual(self.batch(batch["id"])["state"], "generating")
        runs = self.runs()
        for _ in range(3):
            self.advance_again(batch["id"])
        self.assertEqual(self.runs(), runs)
        self.drain()
        self.assertEqual(self.batch(batch["id"])["state"], "done")
        self.assertEqual(self.runs(), 6)
        self.assertEqual(len(self.calls(current["project_id"])), 2)

    def test_the_same_link_again_returns_the_same_batch(self):
        first = self.start(key="first-click")
        again = self.start(key="first-click")
        second = self.start(key="second-click")
        self.assertEqual({first["id"], again["id"], second["id"]}, {first["id"]})
        self.assertEqual((self.count(MarketingFirstBatchRecord), self.count(ProductIntakeRecord)), (1, 1))
        other = self.start(market="Canada")
        self.assertNotEqual(other["id"], first["id"], "another market is another first batch")

    def test_a_worker_restart_mid_batch_continues_where_it_stopped(self):
        batch = self.start()
        self.drain(job_types=("products.intake",))
        # A Worker takes the advance Job and dies before finishing it.
        claimed = jobs.claim_next("doomed-worker", lease_seconds=1, job_types=("marketing.first_batch",))
        self.assertIsNotNone(claimed)
        jobs.mark_running(claimed.context, claimed.id, "doomed-worker")
        with platform_session() as session:
            session.execute(update(JobRecord).where(JobRecord.id == claimed.id)
                            .values(lease_expires_at=utcnow() - timedelta(minutes=5)))
        jobs.recover_expired_jobs()
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual([c.kind for c in self.calls(done["project_id"])], ["understanding", "ideas"])
        self.assertEqual(self.runs(), 6)
        self.assertEqual((self.count(MarketingProjectRecord), self.count(ProductRecord, name="Acme Charge Home")), (1, 1))

    def test_an_image_lost_in_a_crash_is_never_sent_again(self):
        batch = self.start()
        self.drain(job_types=("products.intake", "marketing.plan", "marketing.first_batch"))
        self.assertEqual(self.batch(batch["id"])["state"], "generating")
        # One image's call was on its way when the Worker died: its outcome is unknown.
        with tenant_session(self.context) as session:
            item = session.scalars(select(RunItemRecord).where(RunItemRecord.workspace_id == self.context.workspace_id)
                                   .order_by(RunItemRecord.created_at, RunItemRecord.id)).first()
            item.state = "running"
            lost = item.id
        self.drain()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["state"], stopped["attention"]["reason"]), ("needs_attention", "uncertain"))
        self.assertIsNone(stopped["resume"], "an uncertain image waits for reconciliation")
        self.assertEqual((self.runs(), self.images.calls), (6, 5), "the lost image is not sent again")
        with tenant_session(self.context) as session:
            lost_item = session.get(RunItemRecord, lost)
            self.assertEqual(lost_item.state, "uncertain")
            # The run to reconcile is named, so the reading page can point at its reconciliation (#204).
            self.assertEqual(stopped["attention"]["run_ids"], [lost_item.generation_run_id])


class FirstBatchStopTests(FirstBatchFixtures):
    def test_several_models_stop_until_one_is_chosen(self):
        self.reading(card(("7 kW", "11 kW")))
        stopped = self.started_and_drained()
        self.assertEqual((stopped["state"], stopped["needs_attention"]), ("needs_attention", True))
        self.assertEqual((stopped["attention"]["reason"], stopped["attention"]["variants"]),
                         ("several_models", ["7 kW", "11 kW"]))
        self.assertTrue(stopped["attention"]["resumable"])
        self.assertEqual(stopped["resume"]["requires"], ["selected_variant"])
        self.assertIsNone(stopped["product_id"])
        self.assertEqual(self.count(MarketingProjectRecord), 0)
        refused = self.resume(stopped, expect=422, selected_variant="22 kW")
        self.assertEqual(refused["code"], "variant_selection_required")
        resumed = self.resume(stopped, selected_variant="11 kW")
        self.assertEqual((resumed["state"], resumed["selected_variant"]), ("understanding", "11 kW"))
        self.drain()
        done = self.batch(stopped["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, done["project_id"])
            self.assertTrue(row.source_text.endswith("Chosen model: 11 kW"))

    def test_a_page_that_cannot_be_read_ends_the_batch(self):
        self.web.routes[("acmecharge.example", "/products/home")] = httpx.Response(403)
        ended = self.started_and_drained()
        self.assertEqual((ended["state"], ended["needs_attention"]), ("failed", False))
        self.assertEqual((ended["attention"]["reason"], ended["attention"]["code"]), ("page_unreadable", "access_denied"))
        self.assertFalse(ended["attention"]["resumable"])
        self.assertIsNone(ended["resume"])
        self.assertEqual(self.count(MarketingProjectRecord), 0)
        with tenant_session(self.context) as session:
            self.assertEqual(session.get(OperationRecord, ended["operation_id"]).state, "failed")
        refused = self.resume(ended, expect=409)
        self.assertEqual(refused["code"], "first_batch_not_stopped")
        # Pasting the link again reads it again.
        self.web.routes[("acmecharge.example", "/products/home")] = httpx.Response(
            200, headers={"content-type": "text/html; charset=utf-8"}, text=PAGE)
        self.assertNotEqual(self.start()["id"], ended["id"])

    def test_fewer_than_two_claims_stop_before_any_image(self):
        with patch("app.marketing.ideas.example", side_effect=one_claim):
            stopped = self.started_and_drained()
        self.assertEqual((stopped["state"], stopped["attention"]["reason"]), ("needs_attention", "too_few_claims"))
        self.assertEqual(stopped["resume"]["requires"], ["additional_text"])
        self.assertEqual((self.runs(), self.count(MarketingGenerationLinkRecord)), (0, 0))
        calls = self.calls(stopped["project_id"])
        self.assertEqual([c.kind for c in calls], ["understanding", "ideas"])
        self.assertEqual(calls[1].error_code, "planner_output_invalid")
        # A stop of its own: the extra drafting kept for a refused draft is not spent on it.
        self.assertFalse(self.record(stopped["id"]).progress_json["ideas_retry_used"])
        # The overview reads the stop per product.
        project = self.read_ideas({"id": stopped["project_id"]})
        self.assertEqual(project["first_batch"], {"id": stopped["id"], "state": "needs_attention",
                                                  "needs_attention": True, "reason": "too_few_claims"})
        listed = self.client.get("/api/v1/marketing/ideas").json()["items"]
        self.assertEqual([i["first_batch"]["needs_attention"] for i in listed if i["id"] == stopped["project_id"]], [True])
        # More material: the understanding and the ideas are drafted again from it.
        refused = self.resume(stopped, expect=422)
        self.assertEqual(refused["code"], "source_required")
        resumed = self.resume(stopped, additional_text="Acme Charge Home fits a 32 A home circuit.")
        self.assertEqual(resumed["state"], "understanding")
        self.drain()
        done = self.batch(stopped["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        with tenant_session(self.context) as session:
            self.assertIn("32 A home circuit", session.get(MarketingProjectRecord, done["project_id"]).source_text)

    def test_a_refused_draft_is_drafted_again_once_with_its_errors(self):
        with patch("app.marketing.ideas.example", side_effect=drafts(repeated_mechanism)):
            done = self.started_and_drained()
        self.assertEqual(done["state"], "done", done["attention"])
        calls = self.calls(done["project_id"])
        self.assertEqual([(c.kind, c.state) for c in calls],
                         [("understanding", "succeeded"), ("ideas", "failed"), ("ideas", "succeeded")])
        feedback = calls[2].input_json["rejected_plan_feedback"]
        self.assertEqual(feedback["previous_call_id"], calls[1].id)
        self.assertEqual(feedback["validation_errors"][0]["type"], "expressions_not_distinct")
        self.assertTrue(self.record(done["id"]).progress_json["ideas_retry_used"])
        self.assertEqual(self.runs(), 6)

    def test_refused_twice_stops(self):
        with patch("app.marketing.ideas.example", side_effect=repeated_mechanism):
            stopped = self.started_and_drained()
        self.assertEqual((stopped["state"], stopped["attention"]["reason"]), ("needs_attention", "ideas_refused"))
        calls = self.calls(stopped["project_id"])
        self.assertEqual([c.kind for c in calls], ["understanding", "ideas", "ideas"])
        self.assertTrue(all(c.error_code == "planner_output_invalid" for c in calls[1:]))
        self.assertEqual(self.runs(), 0)
        # The user may ask for one more draft.
        self.assertEqual(stopped["resume"]["requires"], [])
        self.resume(stopped)
        self.drain()
        self.assertEqual(self.batch(stopped["id"])["state"], "done")
        self.assertEqual(len(self.calls(stopped["project_id"])), 4)

    def test_a_fact_without_its_source_is_set_aside_and_the_batch_goes_on(self):
        # #297: one quote joined two passages of the source. The draft is not refused and nothing is drafted
        # again: that fact is listed with the claims read without a source, the other facts are kept.
        with patch("app.marketing.planner.example_result", side_effect=understandings(spliced_quote)):
            done = self.started_and_drained()
        self.assertEqual(done["state"], "done", done["attention"])
        calls = self.calls(done["project_id"])
        self.assertEqual([(c.kind, c.state) for c in calls], [("understanding", "succeeded"), ("ideas", "succeeded")])
        self.assertFalse(self.record(done["id"]).progress_json["understanding_retry_used"])
        with tenant_session(self.context) as session:
            stored = session.get(MarketingProjectRecord, done["project_id"]).understanding_json
        self.assertEqual([f["id"] for f in stored["facts"]], ["f1"])
        [aside] = stored["unsupported_claims"]
        self.assertEqual(aside["id"], "f2")
        # The call's record says which fact was set aside and why.
        [why] = calls[0].output_json["set_aside_facts"]
        self.assertEqual((why["type"], why["loc"]), ("fact_source_missing", ["facts", 1, "source_quote"]))
        self.assertIn("f2", why["msg"])
        self.assertEqual(self.runs(), 6)

    def test_a_refused_understanding_is_drafted_again_once(self):
        # #267: drafting again is kept for an understanding refused for another reason.
        with patch("app.marketing.planner.example_result", side_effect=understandings(no_situations)):
            done = self.started_and_drained()
        self.assertEqual(done["state"], "done", done["attention"])
        calls = self.calls(done["project_id"])
        self.assertEqual([(c.kind, c.state) for c in calls],
                         [("understanding", "failed"), ("understanding", "succeeded"), ("ideas", "succeeded")])
        self.assertEqual(calls[0].error_code, "planner_output_invalid")
        self.assertEqual(calls[0].output_json["validation_errors"][0]["loc"], ["situations"])
        # The second draft reads the refused draft and what was wrong with it.
        feedback = calls[1].input_json["rejected_plan_feedback"]
        self.assertEqual((feedback["policy"], feedback["previous_call_id"]), (service.REPAIRS["understanding"], calls[0].id))
        self.assertEqual(feedback["validation_errors"][0]["loc"], ["situations"])
        self.assertEqual(feedback["rejected_plan"]["situations"], [])
        progress = self.record(done["id"]).progress_json
        self.assertEqual((progress["understanding_retry_used"], progress["ideas_retry_used"]), (True, False))
        self.assertEqual(self.runs(), 6)

    def test_a_quote_ending_in_a_period_the_source_lacks_is_not_refused(self):
        # #293: the page ran one selling point into the next; the model ended its quote with a period.
        with patch("app.marketing.planner.example_result", side_effect=understandings(period_added)):
            done = self.started_and_drained()
        self.assertEqual(done["state"], "done", done["attention"])
        calls = self.calls(done["project_id"])
        self.assertEqual([(c.kind, c.state) for c in calls], [("understanding", "succeeded"), ("ideas", "succeeded")])
        self.assertFalse(self.record(done["id"]).progress_json["understanding_retry_used"])
        self.assertEqual(self.runs(), 6)

    def test_an_understanding_refused_twice_stops(self):
        with patch("app.marketing.planner.example_result", side_effect=understandings(no_situations, no_situations)):
            stopped = self.started_and_drained()
            self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                             ("needs_attention", "step_failed", "understanding"))
            self.assertEqual(stopped["attention"]["code"], "planner_output_invalid")
            self.assertEqual([(c.kind, c.state) for c in self.calls(stopped["project_id"])],
                             [("understanding", "failed")] * 2)
            self.assertEqual(self.runs(), 0)
            # The user may ask for one more draft, which carries the last refusal too.
            self.assertEqual(stopped["resume"]["requires"], [])
            self.resume(stopped)
            self.drain()
        self.assertEqual(self.batch(stopped["id"])["state"], "done")
        calls = self.calls(stopped["project_id"])
        self.assertEqual([c.kind for c in calls], ["understanding"] * 3 + ["ideas"])
        self.assertEqual(calls[2].input_json["rejected_plan_feedback"]["previous_call_id"], calls[1].id)

    def test_a_batch_started_before_the_retry_was_quoted_keeps_stopping(self):
        # Its confirmed maximum has no second understanding in it.
        batch = self.start()
        with tenant_session(self.context) as session:
            row = session.get(MarketingFirstBatchRecord, batch["id"])
            row.progress_json = {k: v for k, v in row.progress_json.items() if k != "understanding_retry_used"}
        with patch("app.marketing.planner.example_result", side_effect=understandings(no_situations)):
            self.drain()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["attention"]["reason"], stopped["attention"]["step"]), ("step_failed", "understanding"))
        self.assertEqual(len(self.calls(stopped["project_id"])), 1)


class FirstBatchWayBackTests(FirstBatchFixtures):
    """A user who left the reading page before the product existed finds the batch again (#204)."""

    def test_a_batch_is_listed_until_it_has_a_product(self):
        self.reading(card(("7 kW", "11 kW")))
        batch = self.start()
        listed = self.without_product()["items"]
        self.assertEqual([(i["id"], i["state"], i["needs_attention"], i["source_url"]) for i in listed],
                         [(batch["id"], "reading", False, LINK)])
        self.drain()
        stopped = self.without_product()["items"]
        self.assertEqual([(i["id"], i["state"], i["reason"]) for i in stopped],
                         [(batch["id"], "needs_attention", "several_models")])
        self.resume(self.batch(batch["id"]), selected_variant="7 kW")
        self.drain()
        self.assertEqual(self.batch(batch["id"])["state"], "done")
        self.assertEqual(self.without_product()["items"], [], "the product lists it from now on")

    def test_an_ended_batch_is_not_listed(self):
        self.web.routes[("acmecharge.example", "/products/home")] = httpx.Response(403)
        self.assertEqual(self.started_and_drained()["state"], "failed")
        self.assertEqual(self.without_product()["items"], [])

    def test_pasted_text_has_no_link(self):
        batch = self.start(url=None, text="Acme Charge Home: a 7 kW home charger with an app.")
        self.assertEqual([(i["id"], i["source_url"]) for i in self.without_product()["items"]], [(batch["id"], None)])


class FirstBatchImageFailureTests(FirstBatchFixtures):
    def test_images_refused_for_the_key_say_why(self):
        self.images = RefusedImages()
        stopped = self.started_and_drained()
        self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                         ("needs_attention", "step_failed", "images"))
        # Every image failed the same way: the stop names it, so the page can say what to do (#204).
        self.assertEqual(stopped["attention"]["code"], "credential_rejected")
        self.assertEqual(len(stopped["attention"]["combination_ids"]), 6)
        self.assertIsNone(stopped["attention"].get("run_ids"))
        # Pages that render a run item's leading code read it exactly as before.
        from app.generation.run_queries import error_code_of
        with tenant_session(self.context) as session:
            summaries = {item.error_summary for item in session.scalars(select(RunItemRecord).where(
                RunItemRecord.workspace_id == self.context.workspace_id)).all()}
        self.assertEqual(summaries, {"provider_rejected: credential_rejected"})
        self.assertEqual({error_code_of(summary) for summary in summaries}, {"provider_rejected"})

    def summaries_and_refusals(self):
        from app.generation.models import ProviderAttemptEventRecord
        with tenant_session(self.context) as session:
            summaries = {item.error_summary for item in session.scalars(select(RunItemRecord).where(
                RunItemRecord.workspace_id == self.context.workspace_id)).all()}
            events = session.scalars(select(ProviderAttemptEventRecord).where(
                ProviderAttemptEventRecord.workspace_id == self.context.workspace_id,
                ProviderAttemptEventRecord.event_type == "failure_classified")).all()
            refusals = [(event.payload_json.get("provider"), event.request_id) for event in events]
        return summaries, refusals

    def test_images_openai_refused_say_which_kind_of_refusal(self):
        # The real OpenAI adapter, not a fake that already knows the code: the refusal's kind reaches the stop (#309).
        self.images = OpenAIRefuses(400, {"code": "moderation_blocked", "type": "image_generation_user_error"})
        stopped = self.started_and_drained()
        self.assertEqual((stopped["attention"]["reason"], stopped["attention"]["step"], stopped["attention"]["code"]),
                         ("step_failed", "images", "moderation_blocked"))
        self.assertEqual(len(stopped["attention"]["combination_ids"]), 6)
        summaries, refusals = self.summaries_and_refusals()
        self.assertEqual(summaries, {"provider_rejected: moderation_blocked"})
        # Each attempt keeps OpenAI's own status, code, type and request id; never OpenAI's words.
        self.assertEqual(len(refusals), 6)
        self.assertEqual({json.dumps(provider, sort_keys=True) for provider, _ in refusals},
                         {json.dumps({"http_status": 400, "error_code": "moderation_blocked",
                                      "error_type": "image_generation_user_error"}, sort_keys=True)})
        self.assertEqual(sorted(request_id for _, request_id in refusals),
                         sorted(f"req_fixture_{n}" for n in range(1, 7)))
        self.assertNotIn("fixture refuses", json.dumps([provider for provider, _ in refusals]))

    def test_any_other_openai_refusal_keeps_openais_code_after_its_kind(self):
        self.images = OpenAIRefuses(400, {"code": "invalid_value", "type": "invalid_request_error"})
        stopped = self.started_and_drained()
        self.assertEqual(stopped["attention"]["code"], "openai_400")
        summaries, _ = self.summaries_and_refusals()
        self.assertEqual(summaries, {"provider_rejected: openai_400: invalid_value"})
        from app.generation.run_queries import error_code_of
        self.assertEqual({error_code_of(summary) for summary in summaries}, {"provider_rejected"})


class FirstBatchDeferredImageTests(FirstBatchFixtures):
    """Images made by a platform that accepts a job and delivers later (#364)."""

    def setUp(self):
        super().setUp()
        self.byok()

    def items(self):
        with tenant_session(self.context) as session:
            rows = session.scalars(select(RunItemRecord).where(RunItemRecord.workspace_id == self.context.workspace_id)
                                   .order_by(RunItemRecord.created_at, RunItemRecord.id)).all()
            for row in rows:
                session.expunge(row)
            return rows

    def waiting_jobs(self):
        with tenant_session(self.context) as session:
            return session.scalars(select(JobRecord).where(JobRecord.workspace_id == self.context.workspace_id,
                                                           JobRecord.error_code == "waiting_on_provider")).all()

    def look_again_now(self):
        with tenant_session(self.context) as session:
            session.execute(update(JobRecord).where(JobRecord.workspace_id == self.context.workspace_id,
                                                    JobRecord.error_code == "waiting_on_provider")
                            .values(next_attempt_at=utcnow() - timedelta(seconds=1)))

    def test_batch_keeps_running_while_an_image_waits_on_its_platform(self):
        self.images = DeferredImages(hold={1})
        batch = self.start("byok")
        self.drain()
        waiting = self.batch(batch["id"])
        self.assertEqual(waiting["state"], "generating", waiting["attention"])
        self.assertFalse(waiting["needs_attention"])
        self.assertIsNone(waiting["resume"])
        items = self.items()
        self.assertEqual(sorted(item.state for item in items), ["running"] + ["succeeded"] * 5)
        from app.generation.deferred_call import accepted_call
        running = next(item for item in items if item.state == "running")
        with tenant_session(self.context) as session:
            self.assertIsNotNone(accepted_call(session, self.context, running.id))
        self.assertEqual(len(self.waiting_jobs()), 1)
        # Asking again while it still waits changes nothing.
        self.advance_again(batch["id"])
        self.assertEqual(self.batch(batch["id"])["state"], "generating")
        # The platform delivers: the same image is collected, never sent again, and the batch goes on.
        self.images.hold.clear()
        self.look_again_now()
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(self.images.calls, 6, "the waiting image was collected, not submitted again")
        self.assertEqual(sorted(item.state for item in self.items()), ["succeeded"] * 6)

    def test_a_platform_reported_failure_does_not_stop_the_batch(self):
        """A platform's "failed" answer for one image leaves the batch going: the others are checked and the batch
        ends; the failed one is made again from the ideas page afterwards (#366; it stopped the batch until then)."""
        self.images = DeferredImages(failing={1})
        batch = self.start("byok")
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual((done["state"], done["attention"], done["resume"]), ("done", None, None))
        items = self.items()
        self.assertEqual(sorted(item.state for item in items), ["failed"] + ["succeeded"] * 5)
        failed = next(item for item in items if item.state == "failed")
        self.assertTrue(failed.error_summary.startswith("provider_reported_failure: "), failed.error_summary)
        self.assertEqual(self.images.calls, 6)
        # The five made were checked; the failed one shows on the ideas page as not made.
        project = self.read_ideas({"id": done["project_id"]})
        self.assertEqual((len(project["ads"]), [p["state"] for p in project["pending"]]), (5, ["failed"]))
        self.assertEqual(self.qc_complete.await_count, 5)
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))
        # Asking again changes nothing: the failed image is never sent again by the batch.
        self.advance_again(batch["id"])
        self.assertEqual((self.batch(batch["id"])["state"], self.images.calls, self.runs()), ("done", 6, 6))

    def test_every_image_failed_by_the_platform_still_stops_and_says_why(self):
        self.images = DeferredImages(failing={1, 2, 3, 4, 5, 6})
        batch = self.start("byok")
        self.drain()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                         ("needs_attention", "step_failed", "images"))
        self.assertEqual(stopped["attention"]["code"], "provider_reported_failure")
        self.assertEqual(len(stopped["attention"]["combination_ids"]), 6)
        self.assertIsNotNone(stopped["resume"])
        # Continuing makes them again: six new images, each with a request of its own.
        self.images.failing = set()
        self.resume(stopped)
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual((self.images.calls, self.runs()), (12, 12))


class FirstBatchRetiredModelTests(FirstBatchFixtures):
    """A batch started on an image model OpenAI shut down since (#311) makes the rest of its ads with the model
    the deployment offers now, at that model's price."""

    def setUp(self):
        super().setUp()
        self.byok()
        # The retired model was cheaper: continuing is priced at the current one.
        prices = {RETIRED: {"1K": "0.05"}, config.OPENAI_IMAGE_MODEL: {"1K": "0.07"}}
        patcher = patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps({"openai": prices}))
        patcher.start()
        self.addCleanup(patcher.stop)

    def run_models(self):
        from app.generation.models import GenerationRecipeSnapshotRecord
        with tenant_session(self.context) as session:
            return sorted(session.scalars(select(GenerationRecipeSnapshotRecord.canonical_json["model"].as_string())
                .join(GenerationRunRecord, (GenerationRunRecord.recipe_snapshot_id == GenerationRecipeSnapshotRecord.id)
                      & (GenerationRunRecord.workspace_id == self.context.workspace_id))
                .where(GenerationRecipeSnapshotRecord.workspace_id == self.context.workspace_id)).all())

    def replacements(self, batch_id):
        with tenant_session(self.context) as session:
            return session.scalars(select(AuditEventRecord.details_json).where(
                AuditEventRecord.workspace_id == self.context.workspace_id, AuditEventRecord.resource_id == batch_id,
                AuditEventRecord.event_type == "marketing.first_batch_image_model_replaced")).all()

    def test_continuing_after_the_model_was_shut_down_makes_the_rest_with_the_current_one(self):
        # As in production on 2026-12-01: started on the old model, and OpenAI refused every image of it.
        self.images = OpenAIRefuses(400, {"code": "invalid_value", "type": "invalid_request_error"})
        with offering(RETIRED):
            batch = self.start("byok")
            self.drain()
            stopped = self.batch(batch["id"])
        self.assertEqual((stopped["attention"]["reason"], stopped["attention"]["step"], stopped["attention"]["code"]),
                         ("step_failed", "images", "openai_400"))
        self.assertEqual(stopped["image_model"], RETIRED)
        # The model is no longer offered: trying again is offered, priced at the current model.
        offer = self.batch(batch["id"])["resume"]
        self.assertIsNotNone(offer)
        self.assertEqual(Decimal(offer["maximum_cost"]),
                         Decimal(stopped["reserved_total"]) + Decimal("0.07") * 6 + Decimal("0.05") * 6)
        self.images = FakeImages()
        self.resume(stopped)
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(done["image_model"], config.OPENAI_IMAGE_MODEL)
        # Each run keeps the model it was made with: six refused on the old one, six made on the current one.
        self.assertEqual(self.run_models(), sorted([RETIRED] * 6 + [config.OPENAI_IMAGE_MODEL] * 6))
        project = self.read_ideas({"id": done["project_id"]})
        self.assertEqual((len(project["ads"]), project["pending"]), (6, []))
        # Each ad's draft at this revision is now the one on the current model.
        self.assertEqual(self.count(MarketingGenerationLinkRecord, project_id=done["project_id"]), 6)
        self.assertEqual(self.replacements(batch["id"]), [{"from": RETIRED, "to": config.OPENAI_IMAGE_MODEL}])
        self.assertEqual(Decimal(done["reserved_total"]), self.reserved(done))
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))

    def test_a_batch_still_drafting_when_the_model_was_shut_down_makes_its_ads_with_the_current_one(self):
        with offering(RETIRED):
            batch = self.start("byok")
        self.drain()
        done = self.batch(batch["id"])
        # The current model fits in what the user confirmed, so nothing stops to ask.
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(self.run_models(), [config.OPENAI_IMAGE_MODEL] * 6)
        self.assertEqual(self.replacements(batch["id"]), [{"from": RETIRED, "to": config.OPENAI_IMAGE_MODEL}])
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))

    def test_a_model_still_offered_is_kept_when_continuing(self):
        self.images = OpenAIRefuses(400, {"code": "invalid_value", "type": "invalid_request_error"})
        stopped = self.started_and_drained("byok")
        self.assertEqual(stopped["attention"]["code"], "openai_400")
        self.images = FakeImages()
        self.resume(stopped)
        self.drain()
        done = self.batch(stopped["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(self.run_models(), [config.OPENAI_IMAGE_MODEL] * 12)
        self.assertEqual(self.replacements(stopped["id"]), [])


class FirstBatchPaidTests(FirstBatchFixtures):
    """BYOK with fake answers: what is reserved, against what the user confirmed."""

    def setUp(self):
        super().setUp()
        self.byok()

    def test_the_quote_is_every_step_plus_one_more_drafting_of_each(self):
        quoted = self.quote("byok")
        self.assertTrue(quoted["available"], quoted)
        steps = {step["step"]: step for step in quoted["steps"]}
        reading = first_batch._reading_maximum()
        self.assertEqual(Decimal(steps["reading"]["maximum_cost"]), reading)
        # One more understanding (#267) and one more ideas draft (#193), each kept for a refused draft.
        self.assertEqual([step["step"] for step in quoted["steps"]],
                         ["reading", "understanding", "understanding_retry", "ideas", "ideas_retry", "images", "checks"])
        self.assertEqual([Decimal(steps[s]["maximum_cost"]) for s in ("understanding", "understanding_retry", "ideas", "ideas_retry")],
                         [Decimal("0.1")] * 4)
        self.assertEqual((steps["images"]["quantity"], Decimal(steps["images"]["unit_maximum"])), (6, Decimal("0.05")))
        # Each image's check is in the confirmed total too (#197).
        self.assertEqual((steps["checks"]["quantity"], Decimal(steps["checks"]["unit_maximum"])), (6, Decimal("0.05")))
        self.assertEqual(Decimal(quoted["maximum_cost"]), reading + Decimal("0.4") + Decimal("0.3") + Decimal("0.3"))
        self.assertEqual((quoted["image_provider"], quoted["image_model"]), ("openai", config.OPENAI_IMAGE_MODEL))

    def test_a_retried_draft_finishes_within_the_confirmed_total(self):
        self.planning_answers = [repeated_mechanism, EXAMPLE]
        batch = self.start("byok")
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual([c.kind for c in self.calls(done["project_id"])], ["understanding", "ideas", "ideas"])
        self.assertEqual(Decimal(done["reserved_total"]), self.reserved(done))
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))
        self.assertEqual(Decimal(done["confirmed_max_cost"]) - Decimal(done["reserved_total"]), Decimal("0.1"),
                         "the extra ideas draft was used; only the extra understanding was not reserved")
        self.assertEqual(self.images.calls, 6)
        with tenant_session(self.context) as session:
            states = set(session.scalars(select(SpendReservationRecord.state).where(
                SpendReservationRecord.workspace_id == self.context.workspace_id)).all())
        self.assertEqual(states, {"settled"})

    def test_an_unused_retry_is_never_reserved(self):
        batch = self.start("byok")
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(Decimal(done["reserved_total"]), self.reserved(done))
        self.assertEqual(Decimal(done["confirmed_max_cost"]) - Decimal(done["reserved_total"]), Decimal("0.2"))

    def test_a_refused_understanding_is_drafted_again_within_the_confirmed_total(self):
        self.understanding_answers = [no_situations]
        batch = self.start("byok")
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual([c.kind for c in self.calls(done["project_id"])], ["understanding", "understanding", "ideas"])
        self.assertEqual(Decimal(done["reserved_total"]), self.reserved(done))
        self.assertEqual(Decimal(done["confirmed_max_cost"]) - Decimal(done["reserved_total"]), Decimal("0.1"),
                         "the extra understanding was used; only the extra ideas draft was not reserved")
        # The model is told, after its refused draft, what to correct and how.
        from app.marketing.planner import completion_messages
        retry = [user for _, user in self.planning_requests if "rejected_plan_feedback" in json.loads(user)]
        self.assertEqual(len(retry), 1)
        messages = completion_messages("system", retry[0])
        self.assertEqual([m["role"] for m in messages], ["system", "user", "assistant", "user"])
        self.assertEqual(json.loads(messages[2]["content"])["situations"], [])
        self.assertIn('"loc": ["situations"]', messages[3]["content"])

    def test_the_same_advance_twice_adds_no_reservation(self):
        batch = self.start("byok")
        self.drain(job_types=("products.intake", "marketing.first_batch"))
        self.assertEqual(self.batch(batch["id"])["state"], "understanding")
        before = (self.count(SpendReservationRecord), self.record(batch["id"]).reserved_total)
        for _ in range(3):
            self.advance_again(batch["id"])
        self.assertEqual((self.count(SpendReservationRecord), self.record(batch["id"]).reserved_total), before)

    def test_a_step_past_the_confirmed_total_stops(self):
        batch = self.start("byok")
        self.drain(job_types=("products.intake",))
        # The planning price went up after the user confirmed the start button's maximum (which includes the
        # image checks, #197, so the new price must pass it on the first planning call).
        with patch.dict("os.environ", {"MARKETAI_PLANNING_MAX_COST_USD": "1.05"}):
            self.drain()
            stopped = self.batch(batch["id"])
            self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                             ("needs_attention", "over_budget", "understanding"))
            self.assertGreater(Decimal(stopped["attention"]["needed"]), Decimal(stopped["confirmed_max_cost"]))
            self.assertEqual(self.calls(stopped["project_id"]), [])
            self.assertEqual(self.count(SpendReservationRecord), 1, "only the reading is reserved")
            # Continuing confirms the new maximum, as the start button does.
            offer = stopped["resume"]
            self.assertGreater(Decimal(offer["maximum_cost"]), Decimal(stopped["confirmed_max_cost"]))
            stale = self.client.post(f"/api/v1/marketing/first-batch/{batch['id']}/resume",
                                     json={"quote_hash": "0" * 64}, headers=self.headers())
            self.assertEqual((stale.status_code, stale.json()["code"]), (409, "first_batch_quote_changed"))
            resumed = self.resume(stopped)
            self.assertEqual(resumed["confirmed_max_cost"], offer["maximum_cost"])
            self.assertEqual(resumed["state"], "understanding")
            self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))

    def test_a_quote_the_user_did_not_see_is_refused(self):
        refused = self.start("byok", quote_hash="0" * 64, expect=409)
        self.assertEqual(refused["code"], "first_batch_quote_changed")
        self.assertEqual((self.count(MarketingFirstBatchRecord), self.count(ProductIntakeRecord)), (0, 0))


class FirstBatchKeyTests(FirstBatchFixtures):
    def spend_limit(self, limit="5"):
        """A paid entitlement and a spend limit, and no key of any provider."""
        from app.entitlements.cost_models import SpendGuardrailRecord
        from app.entitlements.models import EntitlementProjectionRecord
        with tenant_session(self.context) as session:
            session.merge(EntitlementProjectionRecord(workspace_id=self.context.workspace_id, entitlement_version=1,
                lease_sequence=1, semantic_hash="first-batch-test", issued_at=utcnow(), valid_until=utcnow() + timedelta(days=1),
                resolved_entitlements_json={"controlled_mock": True, "storage.bytes.max": 10 * 1024 ** 3}))
            session.add(SpendGuardrailRecord(workspace_id=self.context.workspace_id, budget_currency="USD",
                per_operation_limit=Decimal(limit), rolling_24h_limit=Decimal(limit), period_limit=Decimal(limit),
                outstanding_exposure_limit=Decimal(limit), created_at=utcnow(), updated_at=utcnow(), updated_by="owner"))

    def save_key(self, provider):
        with tenant_session(self.context) as session:
            admin = CredentialAdmin(CredentialProtector.local_only())
            credential = admin.create(session, self.owner_ctx(self.context), credential_key=provider,
                                      provider=provider, plaintext=f"{provider}-test-key".encode())
            admin.bind(session, self.owner_ctx(self.context), binding_scope="generation", provider=provider,
                       credential_version_id=credential.credential_version_id)

    def test_a_gemini_key_alone_asks_for_an_openai_key(self):
        self.spend_limit()
        self.save_key("gemini")
        with patch.dict("os.environ", PLANNING_ENV), patch.object(config, "GENERATION_MAX_COSTS_JSON", IMAGE_PRICES):
            quoted = self.quote("byok")
            self.assertEqual((quoted["available"], quoted["unavailable_reason"]), (False, "openai_key_required"))
            refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=409)
        self.assertEqual((refused["code"], refused["params"]["reason"]), ("first_batch_unavailable", "openai_key_required"))

    def test_missing_only_the_key_the_quote_names_what_the_key_will_let_start(self):
        # The start page writes this number on "save the key and start" (design doc §5.1, #216).
        self.spend_limit()
        with patch.dict("os.environ", {**PLANNING_ENV, **QC_ENV}), patch.object(config, "GENERATION_MAX_COSTS_JSON", IMAGE_PRICES):
            quoted = self.quote("byok")
            self.assertEqual((quoted["available"], quoted["unavailable_reason"]), (False, "openai_key_required"))
            reading = first_batch._reading_maximum()
            self.assertEqual({step["step"]: Decimal(step["maximum_cost"]) for step in quoted["steps"]},
                             {"reading": reading, "understanding": Decimal("0.1"), "understanding_retry": Decimal("0.1"),
                              "ideas": Decimal("0.1"), "ideas_retry": Decimal("0.1"), "images": Decimal("0.3"),
                              "checks": Decimal("0.3")})
            self.assertEqual(Decimal(quoted["maximum_cost"]), reading + Decimal("1.0"))
            # Naming the number starts nothing: without the key the start is still refused.
            refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=409)
            self.assertEqual(refused["params"]["reason"], "openai_key_required")
            # With the key saved, the same number is what starting confirms.
            self.save_key("openai")
            ready = self.quote("byok")
        self.assertTrue(ready["available"], ready)
        self.assertEqual(ready["maximum_cost"], quoted["maximum_cost"])

    def test_missing_the_key_and_an_image_price_the_quote_names_no_maximum(self):
        # Saving the key would not let it start, so there is no number to write on the button.
        self.spend_limit()
        with patch.dict("os.environ", {**PLANNING_ENV, **QC_ENV}), patch.object(config, "GENERATION_MAX_COSTS_JSON", "{}"):
            quoted = self.quote("byok")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"], quoted["maximum_cost"]),
                         (False, "openai_key_required", "0"))

    def test_missing_the_key_a_total_over_the_spend_limit_names_no_maximum(self):
        # The whole batch is about 1.05; a limit of 0.5 per operation would refuse it once the key is saved.
        self.spend_limit("0.5")
        with patch.dict("os.environ", {**PLANNING_ENV, **QC_ENV}), patch.object(config, "GENERATION_MAX_COSTS_JSON", IMAGE_PRICES):
            quoted = self.quote("byok")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"], quoted["maximum_cost"]),
                         (False, "openai_key_required", "0"))


class FirstBatchTenantTests(FirstBatchFixtures):
    def test_another_workspace_can_neither_read_nor_continue_nor_reuse_it(self):
        self.reading(card(("7 kW", "11 kW")))
        stopped = self.started_and_drained()
        mine = self.context
        self.context = self._make_context()
        self.addCleanup(cancel_workspace_jobs, self.context.workspace_id)
        self.assertEqual(self.batch(stopped["id"], expect=404)["code"], "first_batch_not_found")
        response = self.client.post(f"/api/v1/marketing/first-batch/{stopped['id']}/resume",
                                    json={"quote_hash": stopped["resume"]["quote_hash"], "selected_variant": "7 kW"},
                                    headers=self.headers())
        self.assertEqual((response.status_code, response.json()["code"]), (404, "first_batch_not_found"))
        # The same link in another workspace is that workspace's own first batch.
        theirs = self.start()
        self.assertNotEqual(theirs["id"], stopped["id"])
        # Its Worker cannot advance this workspace's batch either.
        first_batch.run_advance(self.context, stopped["id"])
        self.context = mine
        self.assertEqual(self.batch(stopped["id"])["state"], "needs_attention")
        self.assertEqual(self.record(stopped["id"]).selected_variant, None)

    def test_another_workspace_does_not_list_it(self):
        self.reading(card(("7 kW", "11 kW")))
        stopped = self.started_and_drained()
        self.assertEqual([i["id"] for i in self.without_product()["items"]], [stopped["id"]])
        self.context = self._make_context()
        self.addCleanup(cancel_workspace_jobs, self.context.workspace_id)
        self.assertEqual(self.without_product()["items"], [])

    def test_another_workspace_sees_no_first_batch_on_its_ideas(self):
        done = self.started_and_drained()
        self.context = self._make_context()
        self.addCleanup(cancel_workspace_jobs, self.context.workspace_id)
        self.assertEqual(self.client.get(f"/api/v1/marketing/ideas/{done['project_id']}").status_code, 404)
        self.assertEqual(self.client.get("/api/v1/marketing/ideas").json()["items"], [])


class PlanFirstTests(FirstBatchFixtures):
    def test_plan_first_drafting_queues_no_first_batch_work(self):
        project = self.create()
        self.execute(self.plan_call(project))
        self.assertEqual(self.read(project)["state"], "understanding_draft")
        self.assertEqual(self.count(JobRecord, type=first_batch.JOB_TYPE), 0)
        self.assertNotIn("first_batch", self.read(project))


class SourceTextTests(FirstBatchFixtures):
    def intake(self, **fields):
        base = {"evidence_json": {}, "input_text": None, "card_json": card()(SimpleNamespace(
            images=(), schema_name=extraction.SCHEMA_NAME, json_schema={})), "source_url": None}
        return SimpleNamespace(**{**base, **fields})

    def test_the_page_summary_and_the_pasted_text(self):
        text = first_batch.source_text(self.intake(
            evidence_json={"fetch": {"digest_text": "Page title: Acme Charge Home"}},
            input_text="Ships with a 5 m cable."))
        self.assertEqual(text, "Page title: Acme Charge Home\n\nShips with a 5 m cable.")

    def test_images_only_use_what_the_model_read_from_them(self):
        text = first_batch.source_text(self.intake())
        self.assertTrue(text.startswith("Acme Charge Home"))
        self.assertIn("Schedule charging from the app", text)

    def test_the_pasted_text_is_kept_whole_when_too_long(self):
        pasted = "Acme Charge Home. " * 700
        text = first_batch.source_text(self.intake(evidence_json={"fetch": {"digest_text": "Page " * 2000}},
                                                   input_text=pasted), "11 kW")
        self.assertLessEqual(len(text), first_batch.SOURCE_LIMIT)
        self.assertIn(pasted.strip(), text)
        self.assertTrue(text.endswith("Chosen model: 11 kW"))

    def test_fewer_than_two_claims_are_told_apart_by_the_validation_errors(self):
        from pydantic import ValidationError
        from app.marketing.ideas_contracts import Ideas
        inputs = {"understanding": example_result("understanding", {"source_text": "Acme Charge Home"}),
                  "market": "United States", "ad_language": "en-US"}
        try:
            Ideas.model_validate(one_claim(inputs))
        except ValidationError as exc:
            errors = exc.errors(include_input=False, include_url=False, include_context=False)
        recorded = json.loads(json.dumps(errors, default=str))
        self.assertTrue(first_batch.too_few_claims(SimpleNamespace(output_json={"validation_errors": recorded})))
        self.assertFalse(first_batch.too_few_claims(SimpleNamespace(output_json={"validation_errors": [
            {"type": "expressions_not_distinct", "loc": ["angles", 0, "expressions", 1, "visual_mechanism"]}]})))
        self.assertFalse(first_batch.too_few_claims(SimpleNamespace(output_json=None)))


class FirstBatchFaultTests(FirstBatchFixtures):
    def test_a_reading_that_cannot_become_a_product_ends_the_batch(self):
        from app.products.intake_service import IntakeProblem
        with patch("app.products.intake_service.proposed_content",
                   side_effect=IntakeProblem(422, "primary_audience_out_of_range", "out of range")):
            ended = self.started_and_drained()
        self.assertEqual((ended["state"], ended["attention"]["reason"], ended["attention"]["code"]),
                         ("failed", "reading_failed", "primary_audience_out_of_range"))
        self.assertEqual((self.count(MarketingProjectRecord), self.count(LibraryEntryRecord)), (0, 0))

    def test_an_advance_failing_on_its_last_attempt_waits_for_the_user(self):
        batch = self.start()
        self.drain(job_types=("products.intake",))
        last_attempt(self.context)
        with patch("app.marketing.first_batch.advance", side_effect=RuntimeError("permission denied for view x")):
            self.drain(job_types=("marketing.first_batch",))
        stopped = self.batch(batch["id"])
        # Our own fault, not a step's (#269): no step failed, so there is no step's code to name.
        self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["code"]),
                         ("needs_attention", "fault", None))
        self.assertEqual(stopped["attention"]["step"], "reading")
        self.assertTrue(stopped["attention"]["resumable"])
        with tenant_session(self.context) as session:
            stops = session.scalars(select(AuditEventRecord.details_json).where(
                AuditEventRecord.workspace_id == self.context.workspace_id, AuditEventRecord.resource_id == batch["id"],
                AuditEventRecord.event_type == "marketing.first_batch_stopped")).all()
        self.assertEqual(stops, [{"reason": "fault", "step": "reading"}])
        self.resume(stopped)
        self.drain()
        self.assertEqual(self.batch(batch["id"])["state"], "done")

    def test_an_advance_failing_with_attempts_left_is_tried_again_without_stopping(self):
        batch = self.start()
        self.drain(job_types=("products.intake",))
        with patch("app.marketing.first_batch.advance", side_effect=RuntimeError("database went away")):
            self.drain(job_types=("marketing.first_batch",))
        record = self.record(batch["id"])
        self.assertEqual((record.state, record.attention_json), ("reading", None))
        with platform_session() as session:  # the Worker's own retry comes due
            session.execute(update(JobRecord).where(JobRecord.workspace_id == self.context.workspace_id,
                                                    JobRecord.state == "retry_wait")
                            .values(next_attempt_at=utcnow() - timedelta(seconds=1)))
        self.drain()
        self.assertEqual(self.batch(batch["id"])["state"], "done")


class FirstBatchPaidFaultTests(FirstBatchFixtures):
    """BYOK: continuing after our own fault (#269) never raises what the user confirmed."""

    def setUp(self):
        super().setUp()
        self.byok()

    def test_continuing_after_a_fault_costs_nothing_more_and_redoes_no_finished_step(self):
        batch = self.start("byok")
        self.drain(job_types=("products.intake", "marketing.first_batch"))
        self.drain(job_types=("marketing.plan",))  # the understanding is drafted; the advance after it fails
        last_attempt(self.context)
        with patch("app.marketing.first_batch.advance", side_effect=RuntimeError("permission denied for view x")):
            self.drain(job_types=("marketing.first_batch",))
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                         ("needs_attention", "fault", "understanding"))
        offer = stopped["resume"]
        self.assertEqual((Decimal(offer["additional_cost"]), offer["requires"]), (Decimal("0"), []))
        self.assertEqual(Decimal(offer["maximum_cost"]), Decimal(stopped["confirmed_max_cost"]))
        resumed = self.resume(stopped)
        self.assertEqual(resumed["confirmed_max_cost"], stopped["confirmed_max_cost"])
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual([c.kind for c in self.calls(done["project_id"])], ["understanding", "ideas"])
        self.assertEqual(Decimal(done["reserved_total"]), self.reserved(done))
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))

    def test_a_step_the_provider_refused_still_offers_to_pay_for_it_again(self):
        from app.marketing.planner import PlannerProviderRefused
        self.complete.side_effect = PlannerProviderRefused("planner_rate_limited", http_status=429)
        batch = self.start("byok")
        self.drain()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["attention"]["reason"], stopped["attention"]["step"], stopped["attention"]["code"]),
                         ("step_failed", "understanding", "planner_rate_limited"))
        # The refused call's maximum was reserved once; trying it again reserves it once more.
        self.assertEqual(Decimal(stopped["resume"]["additional_cost"]), Decimal("0.1"))


def last_attempt(context):
    """Make the queued advance Jobs' next attempt their last, as after the Worker's own retries."""
    with platform_session() as session:
        session.execute(update(JobRecord).where(JobRecord.workspace_id == context.workspace_id,
                                                JobRecord.type == first_batch.JOB_TYPE).values(max_attempts=1))


class FactErrorTests(unittest.TestCase):
    """#267: a refused understanding names every fact it got wrong; an edit is refused exactly as before."""

    SOURCE = "Acme Charge Home charges at 11 kW. It fits most garages. Rated IP65 for outdoor use."

    def understanding(self):
        from app.marketing.ideas_contracts import IdeasUnderstanding
        drafted = example_result("understanding", {"source_text": self.SOURCE})
        drafted["facts"] += [
            {"id": "f2", "statement": "Charges at 11 kW, rated IP65", "confirmation": "unconfirmed",
             "source_quote": "Acme Charge Home charges at 11 kW. Rated IP65"},
            {"id": "f3", "statement": "Charges at 22 kW in most garages", "confirmation": "unconfirmed",
             "source_quote": "It fits most garages."}]
        return IdeasUnderstanding.model_validate(drafted)

    def test_every_wrong_fact_is_named_with_where_it_is_wrong(self):
        errors = service.fact_errors(self.SOURCE, self.understanding())
        self.assertEqual([(e["type"], e["loc"]) for e in errors],
                         [("fact_source_missing", ["facts", 1, "source_quote"]),
                          ("fact_claim_unsupported", ["facts", 2, "statement"])])
        self.assertIn("f2", errors[0]["msg"])
        self.assertIn("f3", errors[1]["msg"])
        self.assertEqual(service.fact_errors(self.SOURCE, understanding_of(self.SOURCE)), [])

    #: A product page that runs each selling point straight into the next, with no period between (#293).
    RUN_ON = ("WORKS WITH EVERY NACS EV – Acme Charge Home fits Model Y (2026) "
              "HARDWIRED 48A POWER – Delivers 48 A at 240 V. Rated IP65.")

    def errors_for(self, *quotes, source=None):
        from app.marketing.ideas_contracts import IdeasUnderstanding
        source = source or self.RUN_ON
        drafted = example_result("understanding", {"source_text": source})
        drafted["facts"] += [{"id": f"q{i}", "statement": "Acme Charge Home", "confirmation": "unconfirmed",
                              "source_quote": quote} for i, quote in enumerate(quotes, start=1)]
        understanding = IdeasUnderstanding.model_validate(drafted)
        return [(e["type"], e["loc"][1]) for e in service.fact_errors(source, understanding)]

    def test_final_punctuation_the_source_lacks_is_not_an_error(self):
        self.assertEqual(self.errors_for(
            "Acme Charge Home fits Model Y (2026).",
            "Acme Charge Home fits Model Y (2026)。",
            "Delivers 48 A at 240 V!",
            "HARDWIRED 48A POWER…",
            "Acme Charge Home fits Model Y (2026) .",
            # A period the source has is still part of the passage.
            "Delivers 48 A at 240 V.",
            "Rated IP65."), [])

    def test_only_whitespace_and_final_punctuation_are_forgiven(self):
        self.assertEqual(self.errors_for(
            "Acme Charge Home fits Model Y (2025).",
            "Acme Charge Home fits Model Y. (2026)",
            "Acme Charge Home fits Model Y (2026) - HARDWIRED 48A POWER.",
            # Nothing is left once the punctuation goes.
            "?!"), [("fact_source_missing", index) for index in range(1, 5)])

    #: A specification table as the page reader keeps it: every cell on a line of its own (#297).
    TABLE = "Weatherproof Rating\nIP65\nOperating Temperature\n−22°F to 122°F\nWeight\n2 lbs"

    def test_lines_joined_by_spaces_are_still_one_passage(self):
        self.assertEqual(self.errors_for(
            "Weatherproof Rating IP65",
            "Weatherproof Rating IP65 Operating Temperature −22°F to 122°F.",
            "Weatherproof  Rating\n\nIP65",
            source=self.TABLE), [])

    def test_other_differences_between_lines_are_still_errors(self):
        self.assertEqual(self.errors_for(
            "IP65 Weatherproof Rating",
            "Weatherproof Rating: IP65",
            "Weatherproof Rating IP65 Weight 2 lbs",
            source=self.TABLE), [("fact_source_missing", index) for index in range(1, 4)])

    def test_wrong_facts_are_set_aside_as_claims_without_a_source(self):
        # #297: neither kind of wrong fact stops a new opening's understanding any more.
        from app.marketing.ideas_contracts import IdeasUnderstanding
        drafted = self.understanding().model_dump(mode="json")
        drafted["unsupported_claims"] = [{"id": "u1", "text": "3x faster than the rest"}]
        drafted["inferences"].append({"id": "i2", "statement": "Fast and easy to fit.", "rationale": "From the page.",
                                      "fact_ids": ["f1", "f2", "f3"]})
        kept, errors = service.set_aside_unsourced(self.SOURCE, IdeasUnderstanding.model_validate(drafted))
        self.assertEqual([f.id for f in kept.facts], ["f1"])
        self.assertEqual([(c.id, c.text) for c in kept.unsupported_claims],
                         [("u1", "3x faster than the rest"), ("f2", "Charges at 11 kW, rated IP65"),
                          ("f3", "Charges at 22 kW in most garages")])
        self.assertEqual([i.fact_ids for i in kept.inferences], [["f1"], ["f1"]])
        self.assertEqual([(e["type"], e["loc"]) for e in errors],
                         [("fact_source_missing", ["facts", 1, "source_quote"]),
                          ("fact_claim_unsupported", ["facts", 2, "statement"])])
        self.assertEqual(service.fact_errors(self.SOURCE, kept), [])

    def test_an_understanding_whose_facts_all_hold_is_kept_as_it_is(self):
        understanding = understanding_of(self.SOURCE)
        kept, errors = service.set_aside_unsourced(self.SOURCE, understanding)
        self.assertIs(kept, understanding)
        self.assertEqual(errors, [])

    def test_validating_an_edit_raises_the_first_error_as_before(self):
        with self.assertRaises(service.MarketingError) as raised:
            service.validate_understanding(SimpleNamespace(source_text=self.SOURCE), self.understanding())
        self.assertEqual((raised.exception.code, raised.exception.detail, raised.exception.field_errors),
                         ("fact_source_missing", "事实引用必须能在原始资料中找到；新增信息请先补充产品资料。", []))


def understanding_of(source):
    """The Controlled Mock understanding of ``source``, whose one fact quotes it."""
    from app.marketing.ideas_contracts import IdeasUnderstanding
    return IdeasUnderstanding.model_validate(example_result("understanding", {"source_text": source}))
