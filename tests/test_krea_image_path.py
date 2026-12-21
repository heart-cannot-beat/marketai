"""Krea as a selectable supplier on the main image path (#368, Task 5.3).

Krea answers through a fake transport here (``tests.test_provider_krea.Fake``); nothing reaches the network. Keys
are bound with ``CredentialAdmin`` directly, except where a Member's refusal over HTTP is the point. The file is
built test for test like ``tests/test_mage_image_path.py``: Krea is the second supplier that is asked twice."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
from unittest.mock import patch

import httpx
import pytest
from PIL import Image
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import config
from app.adapters.blob_store_local import LocalFileBlobStore
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, JobRecord, new_id
from app.entitlements.cost_models import ProviderCallAttemptRecord
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.generation import image_tools
from app.generation.deferred_call import StillWaiting, WaitingForSlot
from app.generation.models import RunItemAssetVersionBindingRecord, RunItemRecord
from app.generation.paid_execution import asset_blob_ref, execute_run_item
from app.main import app
from app.marketing.models import MarketingFirstBatchRecord
from app.platform.http_identity import request_tenant_context
from app.providers.krea import MODELS, KreaProvider
from tests import test_first_batch_supplier as batch_supplier
from tests import test_marketing_ideas_revisions as revisions
from tests import test_mage_image_path as mage_path
from tests.support.library_fixtures import LibraryFixtures, png_bytes
from tests.test_mage_image_path import bind, eligible
from tests.test_provider_krea import (JOB, JOB_URL, KEY, RESULT_ROUTE, SUBMIT, Fake, answer, completed_body,
                                      job_body)

MODEL = "nano-banana-3"
PRICES = {"krea": {model: {"1K": "0.12", "2K": "0.24"} for model in MODELS},
          "openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.30", "2K": "0.50"}}}


def done(fake: Fake, body=None) -> None:
    fake.routes[("GET", JOB_URL)] = answer(200, body if body is not None else completed_body())


def bind_krea(ctx, owner):
    return bind(ctx, owner, "krea", plaintext=KEY)


class TestKreaImagePath(LibraryFixtures):
    # The scaffolding is Mage's: the same Workspace, the same draft, the same queue, the same readers.
    prices = mage_path.TestMageImagePath.prices
    _headers = mage_path.TestMageImagePath._headers
    _preview = mage_path.TestMageImagePath._preview
    _queued_item = mage_path.TestMageImagePath._queued_item
    _run = mage_path.TestMageImagePath._run
    _item = mage_path.TestMageImagePath._item
    _reservations = mage_path.TestMageImagePath._reservations
    _events = mage_path.TestMageImagePath._events
    _catalog = mage_path.TestMageImagePath._catalog

    def setUp(self):
        self.context = self._make_context()
        self.product = self._product_id(self.context)
        app.dependency_overrides[request_tenant_context] = lambda: self.context
        self.addCleanup(app.dependency_overrides.pop, request_tenant_context, None)
        self.client = TestClient(app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)
        self.prices(PRICES)
        self.blobs = LocalFileBlobStore(root=config.DATA_DIR / new_id("blobs"),
                                        public_base_url="http://localhost:9000", signing_secret=b"test-only")

    def _ready(self, ctx=None, provider="krea"):
        ctx = ctx or self.context
        bind(ctx, self.owner_ctx(ctx), provider, plaintext=KEY)
        eligible(ctx)

    def _draft(self, provider="krea", model=MODEL, size="1K", prompt="Acme Charge power bank on a desk"):
        response = self.client.post("/api/v1/generation/drafts", headers=self._headers(), json={
            "product_id": self.product, "provider": provider, "model": model,
            "execution_mode": "byok", "combination_strategy": {"mode": "single"},
            "selectors": {"prompt": prompt},
            "format_config": {"aspect_ratio": "4:5", "image_size": size, "variants": 1}})
        assert response.status_code == 201, response.text
        return response.json()

    # -- offered, and to whom ---------------------------------------------------------------------

    def test_krea_takes_four_of_a_workspaces_images_at_once(self):
        assert KreaProvider.max_in_flight == 4
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = Fake()
        with patch.object(KreaProvider, "max_in_flight", 0), pytest.raises(WaitingForSlot):
            self._run(fake, job_id, item_id)
        # Held back before anything: no request reached Krea, nothing was started or released.
        assert fake.calls == []
        assert self._item(item_id).state == "pending"
        assert self._reservations(item_id) == ["reserved"]
        assert self._events(item_id) == []

    def test_krea_is_offered_only_with_a_bound_key_and_a_price(self):
        eligible(self.context)
        # No price on this deployment: Krea is not listed at all, key or no key.
        self.prices({"openai": PRICES["openai"]})
        assert "krea" not in self._catalog()
        self.prices(PRICES)
        krea = self._catalog()["krea"]
        assert (krea["available"], krea["unavailable_reason"], krea["credential_ready"]) == (
            False, "credential_required", False)
        bind_krea(self.context, self.owner_ctx(self.context))
        krea = self._catalog()["krea"]
        assert (krea["available"], krea["unavailable_reason"], krea["execution_mode"]) == (True, None, "byok")
        assert krea["default_model"] == MODEL
        assert {m["id"]: m["maximum_costs"] for m in krea["models"]} == {
            model: {"1K": "0.12", "2K": "0.24"} for model in MODELS}
        assert all(m["image_tools"] == [] for m in krea["models"])
        self.prices({"openai": PRICES["openai"]})
        assert "krea" not in self._catalog()

    def test_krea_cannot_use_another_workspaces_key(self):
        self._ready()
        assert self._catalog()["krea"]["available"] is True
        other = self._make_context()
        eligible(other)
        self.context, self.product = other, self._product_id(other)
        krea = self._catalog()["krea"]
        assert (krea["available"], krea["unavailable_reason"]) == (False, "credential_required")
        refused = self._preview(self._draft())
        assert refused.status_code == 422, refused.text
        assert refused.json()["code"] == "credential_required"

    def test_member_cannot_bind_a_krea_key(self):
        version = bind_krea(self.context, self.owner_ctx(self.context))
        member = self._make_context(self.context.workspace_id, role="member", actor="member_b")
        self.context = member
        plaintext = base64.b64encode(b"fixture-krea-member-key").decode()
        for response in (
            self.client.post("/api/v1/credentials", json={"credential_key": "krea_member_key", "provider": "krea",
                                                          "plaintext_b64": plaintext}),
            self.client.put(f"/api/v1/credentials/{version}/bindings/generation", json={"provider": "krea"}),
            self.client.post("/api/v1/credentials/krea-key/rotate", json={"new_plaintext_b64": plaintext}),
            self.client.post(f"/api/v1/credentials/{version}/revoke", json={"reason": "member"}),
        ):
            assert response.status_code == 403, response.text
            assert response.json()["code"] == "owner_role_required"

    def test_krea_is_not_on_the_other_image_path(self):
        from app import store
        from app.generation.capabilities import PLATFORM_ADAPTER_REGISTRY
        from app.providers import router
        from app.schemas import AngleSchema, Plan
        assert "krea" not in PLATFORM_ADAPTER_REGISTRY
        listed = self.client.get("/api/providers")
        assert listed.status_code == 200, listed.text
        names = [entry["name"] for entry in listed.json()]
        assert "krea" in router._PROVIDERS
        assert names == [name for name, p in router._PROVIDERS.items() if not getattr(p, "deferred", False)]
        assert names == ["gemini", "openai", "seedream", "mock"]
        store.save_angles(self.context, AngleSchema(product_id=self.product))
        store.save_plan(self.context, Plan(product_id=self.product, mode="full", cap=0, total_full=0))
        refused = self.client.post("/api/runs", json={"product_id": self.product, "provider": "krea"})
        assert refused.status_code == 400, refused.text
        assert "Krea" in refused.json()["detail"]

    def test_krea_preview_is_admitted_without_joining_the_registry(self):
        from app.generation.capabilities import PLATFORM_ADAPTER_REGISTRY, get_capabilities
        from app.generation.selected_preview import create_preview
        from app.plans.defaults import DefaultsProblem, update_defaults
        from app.providers import router
        self._ready()
        bind(self.context, self.owner_ctx(self.context), "mage")
        bind(self.context, self.owner_ctx(self.context), "openai")
        registry_before = json.dumps(PLATFORM_ADAPTER_REGISTRY, sort_keys=True)
        admitted = self._preview(self._draft())
        assert admitted.status_code == 201, admitted.text
        assert json.dumps(PLATFORM_ADAPTER_REGISTRY, sort_keys=True) == registry_before
        with tenant_session(self.context) as session:
            capabilities = get_capabilities(session, self.context)
        assert "krea" not in capabilities["providers"] and "krea" not in capabilities["models"]
        assert not any(model in json.dumps(capabilities["models"]) for model in MODELS)
        with pytest.raises(DefaultsProblem) as refused:
            update_defaults(self.owner_ctx(self.context), expected_revision=0, provider="krea", model=MODEL,
                            execution_mode="byok", aspect_ratio="4:5", variants={"small": 1})
        assert refused.value.code == "provider_unavailable"
        # OpenAI's and Mage's previews are the same, to the byte, with Krea registered or not.
        from app.providers.mage import MODELS as MAGE_MODELS
        drafts = {"openai": self._draft(provider="openai", model=config.OPENAI_IMAGE_MODEL),
                  "mage": self._draft(provider="mage", model=next(iter(MAGE_MODELS)))}
        self.prices({**PRICES, "mage": {model: {"1K": "0.12", "2K": "0.24"} for model in MAGE_MODELS}})
        hashes = {}
        for label, without_krea in (("with", False), ("without", True)):
            with patch.dict(router._PROVIDERS):
                if without_krea:
                    del router._PROVIDERS["krea"]
                for name, draft in drafts.items():
                    with tenant_session(self.context) as session:
                        hashes[(label, name)] = create_preview(session, self.context, draft["id"],
                                                               draft["revision"]).preview_hash
        for name in drafts:
            assert hashes[("with", name)] == hashes[("without", name)], name
        explicit = drafts["openai"]
        with tenant_session(self.context) as session:
            assert create_preview(session, self.context, explicit["id"], explicit["revision"],
                                  adapter_registry=PLATFORM_ADAPTER_REGISTRY).preview_hash == hashes[("with", "openai")]

    # -- through the deferred path ----------------------------------------------------------------

    def test_krea_draft_runs_through_the_deferred_path(self):
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = Fake()
        with pytest.raises(StillWaiting) as waiting:
            self._run(fake, job_id, item_id)
        assert waiting.value.retry_after == 3.0
        assert self._item(item_id).state == "running"
        done(fake)
        self._run(fake, job_id, item_id)
        assert self._item(item_id).state == "succeeded"
        # One submit in all, no idempotency key, the Workspace's own key. (This draft names no reference photo;
        # the upload-then-reference order with a real reference is in ``TestKreaCorrection``.)
        [generate] = fake.generate_calls()
        assert "idempotency-key" not in generate.headers
        assert generate.headers["authorization"] == f"Bearer {KEY.decode()}"
        assert set(json.loads(generate.content)) == {"prompt", "aspect_ratio", "resolution"}
        assert [call.url.path for call in fake.calls if call.method == "POST"] == [
            "/generate/image/google/nano-banana-3"]
        events = self._events(item_id)
        # Krea reports no charge: no usage_reported, and a success settles at the reserved ceiling.
        assert [e.event_type for e in events] == ["dispatch_started", "provider_accepted", "response_received"]
        assert events[0].payload_json["provider"] == "krea"
        assert events[1].request_id == JOB
        assert events[1].payload_json["handle"] == {"job_id": JOB}
        with tenant_session(self.context) as session:
            attempt = session.scalar(select(ProviderCallAttemptRecord).where(
                ProviderCallAttemptRecord.workspace_id == self.context.workspace_id,
                ProviderCallAttemptRecord.run_item_id == item_id))
            assert (attempt.provider, attempt.model) == ("krea", MODEL)
        assert self._reservations(item_id) == ["settled"]
        text = json.dumps([e.payload_json for e in events])
        assert KEY.decode() not in text and "files.krea.example" not in text

    def _stored_after_a_run(self, picture):
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = Fake(**{f"GET {RESULT_ROUTE}": answer(200, content=picture)})
        with pytest.raises(StillWaiting):
            self._run(fake, job_id, item_id)
        done(fake)
        self._run(fake, job_id, item_id)
        assert self._item(item_id).state == "succeeded"
        events = {e.event_type: e.payload_json for e in self._events(item_id)}
        with tenant_session(self.context) as session:
            binding = session.scalar(select(RunItemAssetVersionBindingRecord).where(
                RunItemAssetVersionBindingRecord.workspace_id == self.context.workspace_id,
                RunItemAssetVersionBindingRecord.run_item_id == item_id))
            version = session.get(AssetVersionRecord, binding.asset_version_id)
            stored = asyncio.run(self.blobs.read_committed(asset_blob_ref(session, self.context, version.id),
                                                           20 * 1024 * 1024))
        return stored, events

    def test_a_krea_picture_off_the_chosen_ratio_is_fitted_and_recorded(self):
        buffer = io.BytesIO()
        Image.new("RGB", (912, 1152), (30, 160, 60)).save(buffer, format="JPEG")
        picture = buffer.getvalue()
        stored, events = self._stored_after_a_run(picture)
        with Image.open(io.BytesIO(stored)) as image:
            assert (image.format, image.size) == ("JPEG", (912, 1140))
        fit = events["response_received"]["canvas_fit"]
        assert (fit["policy"], fit["aspect_ratio"], fit["provider_width"], fit["provider_height"]) == (
            "blur-pad-v1", "4:5", 912, 1152)
        assert (fit["width"], fit["height"]) == (912, 1140)
        assert fit["provider_output_sha256"] == hashlib.sha256(picture).hexdigest()
        assert "canvas_fit" not in events["dispatch_started"]

    def test_a_krea_picture_within_one_percent_is_stored_byte_for_byte(self):
        picture = png_bytes((895, 1120), (9, 9, 9))
        stored, events = self._stored_after_a_run(picture)
        assert stored == picture
        assert "canvas_fit" not in events["response_received"]

    def test_a_krea_webp_picture_is_stored_as_it_came(self):
        buffer = io.BytesIO()
        Image.new("RGB", (895, 1120), (20, 200, 20)).save(buffer, format="WEBP", lossless=True)
        picture = buffer.getvalue()
        stored, _ = self._stored_after_a_run(picture)
        assert stored == picture

    def test_a_krea_webp_picture_off_the_chosen_ratio_is_fitted(self):
        buffer = io.BytesIO()
        Image.new("RGB", (912, 1152), (20, 200, 20)).save(buffer, format="WEBP", lossless=True)
        fitted, events = self._stored_after_a_run(buffer.getvalue())
        with Image.open(io.BytesIO(fitted)) as image:
            assert (image.format, image.size) == ("WEBP", (912, 1140))
        assert events["response_received"]["canvas_fit"]["provider_width"] == 912

    def test_the_text_sent_to_krea_has_no_frame_note(self):
        from app.generation.paid_execution import dispatch_prompt
        frozen = {"product": {"content": {"name": "Acme Charge 65W"}}, "prompt": "A charger on a desk.",
                  "format": {"aspect_ratio": "4:5", "variants": 1}}
        assert "Frame:" not in dispatch_prompt(frozen, 0, "krea")
        assert "Frame:" in dispatch_prompt(frozen, 0, "openai")

    def test_an_empty_api_balance_releases_the_reservation(self):
        # Review Focus 1: Krea's API balance is separate from the web app's credits; 402 means nothing was sent.
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = Fake(**{f"POST {SUBMIT}": answer(402, {"status": 402, "message": "Insufficient API credits"})})
        self._run(fake, job_id, item_id)
        item = self._item(item_id)
        assert item.state == "failed"
        assert item.error_summary.startswith("provider_rejected: quota_exhausted"), item.error_summary
        assert self._reservations(item_id) == ["released"]
        assert len(fake.generate_calls()) == 1

    def test_an_unclear_submit_answer_is_uncertain_and_never_sent_again(self):
        # Krea answers 500 to the submit: the job may exist there, so it is never sent a second time.
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = Fake(**{f"POST {SUBMIT}": answer(500, {"message": "oops"})})
        self._run(fake, job_id, item_id)
        self._run(fake, job_id, item_id)
        assert self._item(item_id).state == "uncertain"
        assert self._reservations(item_id) == ["uncertain"]
        assert len(fake.generate_calls()) == 1

    def test_a_failed_krea_generation_releases_the_reservation(self):
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = Fake()
        done(fake, job_body("failed", error={"code": "content_policy", "message": "It did not work"}))
        self._run(fake, job_id, item_id)
        item = self._item(item_id)
        assert item.state == "failed"
        assert item.error_summary == "provider_reported_failure: krea_content_policy"
        assert self._reservations(item_id) == ["released"]

    def test_krea_offers_no_image_tools(self):
        for model in MODELS:
            assert image_tools.supported_tools("krea", model) == []
            for kind, extra in (("upscale", {"scale": 2}), ("remove_background", {}),
                                ("erase", {"region": {"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.2}})):
                with pytest.raises(ValueError):
                    image_tools.validate_tool({"kind": kind, "source_width": 80, "source_height": 100, **extra},
                                              "krea", model)
        assert "upscale" in image_tools.supported_tools("openai", config.OPENAI_IMAGE_MODEL)

    # -- the Run page's "retry failed items" -------------------------------------------------------

    def test_a_retried_krea_item_is_never_submitted_twice(self):
        from app.generation.recovery_preview import (RecoveryPreviewError, consume_recovery_preview,
                                                     create_recovery_preview)
        from app.generation.run_queries import get_run
        outcomes = {}
        for label, body, summary, reservation_after_failure in (
            ("failed", job_body("failed", error={"code": "content_policy", "message": "no"}),
             "provider_reported_failure: krea_content_policy", "released"),
            # Finished without a picture: Krea may have charged, so the reservation settles at its ceiling.
            ("no picture", job_body("completed", result={"urls": []}),
             "provider_reported_failure: krea_no_image", "settled"),
        ):
            with self.subTest(label):
                self.context = self._make_context()
                self.product = self._product_id(self.context)
                self._ready()
                job_id, item_id, run_id = self._queued_item()
                fake = Fake()
                done(fake, body)
                self._run(fake, job_id, item_id)
                assert self._item(item_id).state == "failed"
                assert self._reservations(item_id) == [reservation_after_failure]
                refused, retry_job = None, None
                with tenant_session(self.context) as session:
                    run = get_run(session, self.context, run_id)
                    preview = create_recovery_preview(
                        session, self.context, run_id, command="retry_failed_items",
                        selection_kind="all_eligible_failed", selection_item_ids=[],
                        expected_run_revision=run.revision, idempotency_key=new_id("rp"))
                try:
                    with tenant_session(self.context) as session:
                        consume_recovery_preview(
                            session, self.context, run_id=run_id, command="retry_failed_items",
                            preview_id=preview["id"], preview_hash=preview["preview_hash"],
                            expected_run_revision=run.revision, idempotency_key=new_id("consume"))
                        retry_job = session.scalar(select(JobRecord.id).where(
                            JobRecord.workspace_id == self.context.workspace_id, JobRecord.resource_id == item_id,
                            JobRecord.id != job_id))
                except RecoveryPreviewError as exc:
                    refused = exc.code
                done(fake)
                for job in filter(None, (retry_job, job_id)):   # the retry, if admitted, then the old Job again
                    try:
                        self._run(fake, job, item_id)
                    except StillWaiting:
                        pass
                item = self._item(item_id)
                outcomes[label] = (refused, item.state, item.error_summary, self._reservations(item_id))
                # The retry is refused before anything is queued (the other path's list prices name no Krea
                # model); whatever the reason, the item is never sent again.
                assert outcomes[label] == ("unpriced_call", "failed", summary, [reservation_after_failure])
                assert len(fake.generate_calls()) == 1, outcomes[label]


class TestKreaCorrection(revisions.RevisionFixtures):
    """"Make it again with my notes" (按意见重出) on an ad made with OpenAI, choosing Krea this time."""

    tool = mage_path.TestMageCorrection.tool

    def test_correction_with_krea_sends_the_ad_image_as_a_reference(self):
        from app.marketing.blob_read import read_committed
        project = self.checked_ads("byok")
        bind_krea(self.context, self.owner_ctx(self.context))
        patcher = patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps({
            **json.loads(config.GENERATION_MAX_COSTS_JSON), "krea": PRICES["krea"]}))
        patcher.start()
        self.addCleanup(patcher.stop)
        old = self.ads(project)["c1_1"]
        # Krea offers no image tools: preparing one with Krea is refused before any draft exists.
        refused = self.feedback(project, "c1_1", note="", provider="krea", model=MODEL,
                                image_tool=self.tool(old["asset_version_id"]), expect=422)
        assert refused["code"] == "image_tool_unsupported"
        prepared = self.feedback(project, "c1_1", provider="krea", model=MODEL)
        draft, preview = self.preview(prepared["draft_id"])
        assert preview.status_code == 201, preview.text
        run = self.client.post("/api/v1/generation/runs", headers=self.headers(draft["revision"]),
                               json={"preview_id": preview.json()["id"], "preview_hash": preview.json()["preview_hash"]})
        assert run.status_code == 202, run.text
        with tenant_session(self.context) as session:
            item_id = session.scalar(select(RunItemRecord.id).where(
                RunItemRecord.workspace_id == self.context.workspace_id,
                RunItemRecord.generation_run_id == run.json()["generation_run_id"]))
            job_id = session.scalar(select(JobRecord.id).where(
                JobRecord.workspace_id == self.context.workspace_id, JobRecord.resource_id == item_id))
            ref = asset_blob_ref(session, self.context, old["asset_version_id"])
        source = asyncio.run(read_committed(self.blobs, ref, 20 * 1024 * 1024))
        fake = Fake()
        done(fake)
        asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs,
                                     adapter=KreaProvider(transport=httpx.MockTransport(fake))))
        [generate] = fake.generate_calls()
        uploads = [call for call in fake.calls if call.url.path == "/assets"]
        assert len(uploads) >= 1, "no reference was uploaded"
        assert fake.calls.index(uploads[-1]) < fake.calls.index(generate), "a reference went up after the submit"
        assert any(source in call.content for call in uploads), "the ad image was not sent as a reference"
        body = json.loads(generate.content)
        assert body["image_urls"][0] == "https://files.krea.example/assets/asset-1.jpg"
        # A picture Krea made can still be processed with OpenAI's image tools.
        made = next(ad for ad in self.read_ideas(project)["ads"] if ad["origin"] == "corrected")
        processed = self.feedback(project, asset_version_id=made["asset_version_id"], note="",
                                  provider="openai", model=config.OPENAI_IMAGE_MODEL,
                                  image_tool=self.tool(made["asset_version_id"]))
        assert processed["kind"] == "image_tool"


@pytest.mark.parametrize("model_path", ["app.marketing.api:PrepareGeneration",
                                        "app.marketing.ideas_contracts:PrepareIdeasGeneration"])
def test_the_prepare_requests_accept_krea_and_still_refuse_an_unknown_supplier(model_path):
    import importlib
    from pydantic import ValidationError
    module, _, name = model_path.partition(":")
    request = getattr(importlib.import_module(module), name)
    assert request.model_validate({"provider": "krea", "model": MODEL}).provider == "krea"
    with pytest.raises(ValidationError):
        request.model_validate({"provider": "northpeak-images", "model": MODEL})


# --------------------------------------------------------------------------- the first batch (#366)

FIRST_BATCH_PRICES = {"openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.05"}},
                      "krea": {model: {"1K": "0.12"} for model in MODELS}}


class KreaFirstBatchTests(batch_supplier.SupplierFixtures):
    def setUp(self):
        super().setUp()
        self.prices(FIRST_BATCH_PRICES)

    def bind_krea(self):
        with tenant_session(self.context) as session:
            admin = CredentialAdmin(CredentialProtector.local_only())
            credential = admin.create(session, self.owner_ctx(self.context), credential_key="krea-key",
                                      provider="krea", plaintext=KEY)
            admin.bind(session, self.owner_ctx(self.context), binding_scope="generation", provider="krea",
                       credential_version_id=credential.credential_version_id)

    def test_a_first_batch_can_be_quoted_and_started_with_krea(self):
        from decimal import Decimal
        # Without a key, or without a price, it says what is missing and starts nothing.
        quoted = self.quote_with(image_provider="krea")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"]), (False, "image_key_required"))
        self.assertEqual((quoted["image_provider"], quoted["image_model"]), ("krea", MODEL))
        refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=409, image_provider="krea")
        self.assertEqual(refused["params"], {"reason": "image_key_required"})
        self.bind_krea()
        self.prices({"openai": FIRST_BATCH_PRICES["openai"]})
        quoted = self.quote_with(image_provider="krea")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"]), (False, "price_unavailable"))
        refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=409, image_provider="krea")
        self.assertEqual(refused["params"], {"reason": "price_unavailable"})
        self.assertEqual(self.count(MarketingFirstBatchRecord), 0)
        # With both, it is priced by Krea and made by Krea, each image sent once.
        self.prices(FIRST_BATCH_PRICES)
        quoted = self.quote_with(image_provider="krea")
        self.assertTrue(quoted["available"], quoted)
        images = next(step for step in quoted["steps"] if step["step"] == "images")
        self.assertEqual((images["quantity"], Decimal(images["unit_maximum"]), Decimal(images["maximum_cost"])),
                         (6, Decimal("0.12"), Decimal("0.72")))
        fake = Fake()
        done(fake)
        self.images = fake.provider
        batch = self.start_with(image_provider="krea")
        self.assertEqual((batch["image_provider"], batch["image_model"]), ("krea", MODEL))
        self.settle()
        finished = self.batch(batch["id"])
        self.assertEqual(finished["state"], "done", finished["attention"])
        self.assertEqual(self.run_suppliers(), [("krea", MODEL)] * 6)
        self.assertEqual(len(fake.generate_calls()), 6)

    def test_no_image_at_all_stops_the_batch_when_krea_refuses_every_one(self):
        # The twin of Mage's: Krea's API balance is empty, every image is refused at submit and nothing is made.
        self.bind_krea()
        fake = Fake(**{f"POST {SUBMIT}": answer(402, {"status": 402, "message": "Insufficient API credits"})})
        self.images = fake.provider
        batch = self.start_with(image_provider="krea")
        self.settle()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                         ("needs_attention", "step_failed", "images"))
        self.assertEqual(stopped["attention"]["code"], "quota_exhausted")
        self.assertEqual(len(stopped["attention"]["combination_ids"]), 6)
