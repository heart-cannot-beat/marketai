"""Mage as a selectable supplier on the main image path (#365, Task 2.3).

Mage answers through a fake transport here; nothing reaches the network. Keys are bound with ``CredentialAdmin``
directly (#365), except where a Member's refusal over HTTP is the point."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

import httpx
import pytest
from PIL import Image
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import config
from app.adapters.blob_store_local import LocalFileBlobStore
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, JobRecord, new_id, utcnow
from app.entitlements.cost_models import (ProviderCallAttemptRecord, SpendGuardrailRecord, SpendReservationRecord)
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.entitlements.models import EntitlementProjectionRecord
from app.generation import image_tools
from app.generation.deferred_call import StillWaiting
from app.generation.models import ProviderAttemptEventRecord, RunItemAssetVersionBindingRecord, RunItemRecord
from app.generation.paid_execution import asset_blob_ref, execute_run_item
from app.main import app
from app.platform.http_identity import request_tenant_context
from app.providers.mage import MODELS, MageProvider
from tests import test_marketing_ideas_revisions as revisions
from tests.support.library_fixtures import LibraryFixtures, png_bytes

BASE = config.MAGE_BASE_URL
RID = "d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff"
STATUS_URL = f"{BASE}/requests/{RID}/status"
RESULT_URL = "https://cdn.example/results/out.png"
OUTPUT = png_bytes((80, 100), (9, 9, 9))
PRICES = {"mage": {model: {"1K": "0.12", "2K": "0.24"} for model in MODELS},
          "openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.30", "2K": "0.50"}}}


def answer(status=200, body=None, **kwargs):
    def respond(request):
        return httpx.Response(status, **({"json": body} if body is not None else {}), **kwargs)
    return respond


def mage_body(**changes) -> dict:
    body = {"request_id": RID, "status": "in_progress", "model_id": "mango-v4",
            "billing": {"mode": "gems", "gems_charged": 64}, "result": None, "results": [], "error": None,
            "status_url": STATUS_URL}
    body.update(changes)
    return body


def completed() -> dict:
    result = {"id": "img_1", "type": "image", "url": RESULT_URL}
    return mage_body(status="completed", result=result, results=[result])


def failed(billing) -> dict:
    return mage_body(status="failed", billing=billing,
                     error={"code": "generation_failed", "message": "It did not work"})


class FakeMage:
    """Mage's API as a fake transport: records every request and answers from ``routes``."""

    def __init__(self, **routes):
        self.calls: list[httpx.Request] = []
        self.uploads: list[bytes] = []
        self.routes = {("POST", f"{BASE}/mango/generate"): answer(202, mage_body()),
                       ("GET", STATUS_URL): answer(200, mage_body()),
                       ("GET", RESULT_URL): answer(200, content=OUTPUT),
                       ("POST", f"{BASE}/uploads"): self._ticket}
        for key, value in routes.items():
            method, _, url = key.partition(" ")
            self.routes[(method, url)] = value

    def _ticket(self, request):
        n = len([c for c in self.calls if c.url.path.endswith("/uploads")])
        self.routes[("PUT", f"https://storage.example/ref{n}")] = self._put
        return httpx.Response(200, json={"upload_url": f"https://storage.example/ref{n}?sig=s{n}", "method": "PUT",
                                         "headers": {"Content-Type": json.loads(request.content)["content_type"]},
                                         "url": f"https://cdn.example/ref{n}"})

    def _put(self, request):
        self.uploads.append(request.content)
        return httpx.Response(200)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        route = self.routes.get((request.method, f"{request.url.scheme}://{request.url.host}{request.url.path}"))
        if route is None:
            pytest.fail(f"unexpected request {request.method} {request.url.host}{request.url.path}")
        return route(request)

    def status(self, body):
        self.routes[("GET", STATUS_URL)] = answer(200, body)

    @property
    def provider(self) -> MageProvider:
        return MageProvider(transport=httpx.MockTransport(self))

    def generate_calls(self):
        return [call for call in self.calls if call.url.path.endswith("/generate")]


def bind(ctx, owner, provider, plaintext=b"mage-test-key"):
    with tenant_session(ctx) as session:
        admin = CredentialAdmin(CredentialProtector.local_only())
        meta = admin.create(session, owner, credential_key=f"{provider}-key", provider=provider, plaintext=plaintext)
        admin.bind(session, owner, binding_scope="generation", provider=provider,
                   credential_version_id=meta.credential_version_id)
        return meta.credential_version_id


def eligible(ctx):
    with tenant_session(ctx) as session:
        session.merge(EntitlementProjectionRecord(workspace_id=ctx.workspace_id, entitlement_version=1,
                      lease_sequence=1, semantic_hash="test", issued_at=utcnow(), valid_until=utcnow() + timedelta(days=1),
                      resolved_entitlements_json={"controlled_mock": True, "storage.bytes.max": 10 * 1024 ** 3}))
        session.add(SpendGuardrailRecord(workspace_id=ctx.workspace_id, budget_currency="USD",
                    per_operation_limit=Decimal("5"), rolling_24h_limit=Decimal("5"), period_limit=Decimal("5"),
                    outstanding_exposure_limit=Decimal("5"), created_at=utcnow(), updated_at=utcnow(), updated_by="owner"))


class TestMageImagePath(LibraryFixtures):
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

    def prices(self, table):
        patcher = patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps(table))
        patcher.start()
        self.addCleanup(patcher.stop)

    def _headers(self, revision=None):
        return {"Idempotency-Key": new_id("key"), **({"If-Match": f'"{revision}"'} if revision else {})}

    def _ready(self, ctx=None, provider="mage"):
        ctx = ctx or self.context
        bind(ctx, self.owner_ctx(ctx), provider)
        eligible(ctx)

    def _draft(self, provider="mage", model="mango-v4", size="1K", prompt="Acme Charge power bank on a desk"):
        response = self.client.post("/api/v1/generation/drafts", headers=self._headers(), json={
            "product_id": self.product, "provider": provider, "model": model,
            "execution_mode": "byok", "combination_strategy": {"mode": "single"},
            "selectors": {"prompt": prompt},
            "format_config": {"aspect_ratio": "4:5", "image_size": size, "variants": 1}})
        assert response.status_code == 201, response.text
        return response.json()

    def _preview(self, draft):
        return self.client.post(f"/api/v1/generation/drafts/{draft['id']}/previews", headers=self._headers(draft["revision"]))

    def _queued_item(self):
        draft = self._draft()
        preview = self._preview(draft)
        assert preview.status_code == 201, preview.text
        run = self.client.post("/api/v1/generation/runs", headers=self._headers(draft["revision"]),
                               json={"preview_id": preview.json()["id"], "preview_hash": preview.json()["preview_hash"]})
        assert run.status_code == 202, run.text
        with tenant_session(self.context) as session:
            item_id = session.scalar(select(RunItemRecord.id).where(
                RunItemRecord.workspace_id == self.context.workspace_id,
                RunItemRecord.generation_run_id == run.json()["generation_run_id"]))
            job_id = session.scalar(select(JobRecord.id).where(
                JobRecord.workspace_id == self.context.workspace_id, JobRecord.resource_id == item_id))
        return job_id, item_id, run.json()["generation_run_id"]

    def _run(self, fake, job_id, item_id):
        asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs, adapter=fake.provider))

    def _item(self, item_id):
        with tenant_session(self.context) as session:
            item = session.get(RunItemRecord, item_id)
            session.expunge(item)
            return item

    def _reservations(self, item_id):
        with tenant_session(self.context) as session:
            return [r.state for r in session.scalars(select(SpendReservationRecord).where(
                SpendReservationRecord.workspace_id == self.context.workspace_id,
                SpendReservationRecord.run_item_id == item_id).order_by(SpendReservationRecord.created_at)).all()]

    def _events(self, item_id):
        with tenant_session(self.context) as session:
            events = session.scalars(select(ProviderAttemptEventRecord).join(
                ProviderCallAttemptRecord,
                ProviderCallAttemptRecord.id == ProviderAttemptEventRecord.provider_call_attempt_id).where(
                ProviderAttemptEventRecord.workspace_id == self.context.workspace_id,
                ProviderCallAttemptRecord.run_item_id == item_id).order_by(ProviderAttemptEventRecord.sequence)).all()
            for event in events:
                session.expunge(event)
            return events

    def _catalog(self):
        response = self.client.get("/api/v1/generation/capabilities")
        assert response.status_code == 200, response.text
        return {option["id"]: option for option in response.json()["provider_options"]}

    def test_mage_takes_sixteen_of_a_workspaces_images_at_once(self):
        # Mage answers 429 past 20 requests at once per account (#365); 16 leaves room for the customer's own use.
        assert MageProvider.max_in_flight == 16
        self._ready()
        job_id, item_id, _ = self._queued_item()
        from app.generation.deferred_call import WaitingForSlot
        fake = FakeMage()
        with patch.object(MageProvider, "max_in_flight", 0), pytest.raises(WaitingForSlot):
            self._run(fake, job_id, item_id)
        # Held back before anything: no request reached Mage, nothing was started or released.
        assert fake.calls == []
        assert self._item(item_id).state == "pending"
        assert self._reservations(item_id) == ["reserved"]
        assert self._events(item_id) == []

    # -- offered, and to whom ---------------------------------------------------------------------

    def test_mage_is_offered_only_with_a_bound_key_and_a_price(self):
        eligible(self.context)
        # No price on this deployment: Mage is not listed at all, key or no key (#365).
        self.prices({"openai": PRICES["openai"]})
        assert "mage" not in self._catalog()
        self.prices(PRICES)
        mage = self._catalog()["mage"]
        assert (mage["available"], mage["unavailable_reason"], mage["credential_ready"]) == (
            False, "credential_required", False)
        bind(self.context, self.owner_ctx(self.context), "mage")
        mage = self._catalog()["mage"]
        assert (mage["available"], mage["unavailable_reason"], mage["execution_mode"]) == (True, None, "byok")
        assert mage["default_model"] == "mango-v4"
        assert {m["id"]: m["maximum_costs"] for m in mage["models"]} == {
            model: {"1K": "0.12", "2K": "0.24"} for model in MODELS}
        assert all(m["image_tools"] == [] for m in mage["models"])
        self.prices({"openai": PRICES["openai"]})
        assert "mage" not in self._catalog()

    def test_an_unpriced_existing_supplier_is_still_listed(self):
        eligible(self.context)
        bind(self.context, self.owner_ctx(self.context), "openai")
        self.prices({})
        catalog = self._catalog()
        assert list(catalog) == ["gemini", "openai", "seedream", "mock"]
        for name in ("gemini", "openai", "seedream"):
            assert catalog[name]["available"] is False
            assert catalog[name]["models"]
            assert all((m["available"], m["maximum_costs"], m["image_sizes"]) == (False, {}, [])
                       for m in catalog[name]["models"])
        # The bound one says the price is missing; the unbound ones say the key is, as before.
        assert catalog["openai"]["unavailable_reason"] == "price_unavailable"
        assert all(m["unavailable_reason"] == "price_unavailable" for m in catalog["openai"]["models"])
        assert catalog["gemini"]["unavailable_reason"] == catalog["seedream"]["unavailable_reason"] == (
            "credential_required")
        assert catalog["mock"]["available"] is True

    def test_mage_cannot_use_another_workspaces_key(self):
        self._ready()
        assert self._catalog()["mage"]["available"] is True
        other = self._make_context()
        eligible(other)
        self.context, self.product = other, self._product_id(other)
        mage = self._catalog()["mage"]
        assert (mage["available"], mage["unavailable_reason"]) == (False, "credential_required")
        refused = self._preview(self._draft())
        assert refused.status_code == 422, refused.text
        assert refused.json()["code"] == "credential_required"

    def test_member_cannot_bind_a_mage_key(self):
        version = bind(self.context, self.owner_ctx(self.context), "mage")
        member = self._make_context(self.context.workspace_id, role="member", actor="member_b")
        self.context = member
        plaintext = base64.b64encode(b"mage-member-key").decode()
        for response in (
            self.client.post("/api/v1/credentials", json={"credential_key": "mage_member_key", "provider": "mage",
                                                          "plaintext_b64": plaintext}),
            self.client.put(f"/api/v1/credentials/{version}/bindings/generation", json={"provider": "mage"}),
            self.client.post("/api/v1/credentials/mage-key/rotate", json={"new_plaintext_b64": plaintext}),
            self.client.post(f"/api/v1/credentials/{version}/revoke", json={"reason": "member"}),
        ):
            assert response.status_code == 403, response.text
            assert response.json()["code"] == "owner_role_required"

    def test_mage_is_not_on_the_other_image_path(self):
        from app import store
        from app.generation.capabilities import PLATFORM_ADAPTER_REGISTRY
        from app.providers import router
        from app.schemas import AngleSchema, Plan
        assert "mage" not in PLATFORM_ADAPTER_REGISTRY
        listed = self.client.get("/api/providers")
        assert listed.status_code == 200, listed.text
        names = [entry["name"] for entry in listed.json()]
        assert names == [name for name, p in router._PROVIDERS.items() if not getattr(p, "deferred", False)]
        assert names == ["gemini", "openai", "seedream", "mock"]
        assert all(set(entry) == {"name", "label", "available", "supports_ref", "models", "default_model",
                                  "est_cost_per_image"} for entry in listed.json())
        store.save_angles(self.context, AngleSchema(product_id=self.product))
        store.save_plan(self.context, Plan(product_id=self.product, mode="full", cap=0, total_full=0))
        refused = self.client.post("/api/runs", json={"product_id": self.product, "provider": "mage"})
        assert refused.status_code == 400, refused.text
        assert "Mage" in refused.json()["detail"]

    def test_mage_preview_is_admitted_without_joining_the_registry(self):
        from app.generation.capabilities import PLATFORM_ADAPTER_REGISTRY, get_capabilities
        from app.generation.selected_preview import create_preview
        from app.plans.defaults import DefaultsProblem, update_defaults
        self._ready()
        bind(self.context, self.owner_ctx(self.context), "openai")
        registry_before = json.dumps(PLATFORM_ADAPTER_REGISTRY, sort_keys=True)
        admitted = self._preview(self._draft())
        assert admitted.status_code == 201, admitted.text
        assert json.dumps(PLATFORM_ADAPTER_REGISTRY, sort_keys=True) == registry_before
        assert "mage" not in PLATFORM_ADAPTER_REGISTRY
        with tenant_session(self.context) as session:
            capabilities = get_capabilities(session, self.context)
        # The other path's own lists: suppliers and their models. ("modes" holds execution modes, never a name.)
        assert "mage" not in capabilities["providers"] and "mage" not in capabilities["models"]
        listed_models = json.dumps(capabilities["models"])
        assert not any(model in listed_models for model in MODELS)
        with pytest.raises(DefaultsProblem) as refused:
            update_defaults(self.owner_ctx(self.context), expected_revision=0, provider="mage", model="mango-v4",
                            execution_mode="byok", aspect_ratio="4:5", variants={"small": 1})
        assert refused.value.code == "provider_unavailable"
        # A supplier already in the registry resolves exactly as before: the same preview hash with the registry
        # passed explicitly, which skips the new lookup.
        draft = self._draft(provider="openai", model=config.OPENAI_IMAGE_MODEL)
        with tenant_session(self.context) as session:
            default = create_preview(session, self.context, draft["id"], draft["revision"]).preview_hash
            explicit = create_preview(session, self.context, draft["id"], draft["revision"],
                                      adapter_registry=PLATFORM_ADAPTER_REGISTRY).preview_hash
        assert default == explicit

    # -- text Mage would refuse -------------------------------------------------------------------

    def _resolve(self, draft):
        from app.generation.models import GenerationDraftRecord
        from app.generation.selection import resolve_selection
        with tenant_session(self.context) as session:
            return resolve_selection(session, self.context, session.get(GenerationDraftRecord, draft["id"]))

    def _same_prompt_on_openai(self, prompt):
        bind(self.context, self.owner_ctx(self.context), "openai")
        return self._draft(provider="openai", model=config.OPENAI_IMAGE_MODEL, prompt=prompt)

    def test_mage_preview_refuses_a_prompt_with_a_handle(self):
        from app.generation.selection import SelectionError
        self._ready()
        prompt = "Acme Charge power bank, as seen on @acme at the airport"
        with pytest.raises(SelectionError) as refused:
            self._resolve(self._draft(prompt=prompt))
        assert refused.value.code == "prompt_handle_not_supported"
        assert refused.value.params == {"handle": "@acme"}
        assert self._resolve(self._same_prompt_on_openai(prompt))["prompt"] == prompt

    def test_mage_preview_refuses_a_handle_in_the_product_facts(self):
        from app.adapters.persistence.models import ProductRecord
        from app.generation.selection import SelectionError
        self._ready()
        with tenant_session(self.context) as session:
            session.get(ProductRecord, self.product).description = "Questions: help@acme.example"
        with pytest.raises(SelectionError) as refused:
            self._resolve(self._draft())
        assert refused.value.code == "prompt_handle_not_supported"
        assert refused.value.params == {"handle": "@acme"}
        assert self._resolve(self._same_prompt_on_openai("Acme Charge power bank on a desk"))["prompt"]

    def test_the_preview_refusal_reaches_the_page_with_the_handle(self):
        from app.adapters.persistence.models import ResolutionPreviewRecord
        from app.providers import router
        self._ready()
        fake = FakeMage()
        # Every Mage adapter the preview could look up talks to the fake, so a request would be recorded.
        wired = patch.dict(router._PROVIDERS, {"mage": fake.provider})
        wired.start()
        self.addCleanup(wired.stop)
        draft = self._draft(prompt="Acme Charge power bank, as seen on @acme at the airport")
        refused = self._preview(draft)
        assert refused.status_code == 422, refused.text
        body = refused.json()
        assert body["code"] == "prompt_handle_not_supported"
        assert body["params"] == {"handle": "@acme"}
        with tenant_session(self.context) as session:
            assert session.scalar(select(ResolutionPreviewRecord.id).where(
                ResolutionPreviewRecord.workspace_id == self.context.workspace_id)) is None
        assert fake.calls == []

    def test_a_supplier_without_a_prompt_rule_never_builds_the_dispatch_text_at_preview(self):
        from app.generation import paid_execution
        from app.generation.selection import has_prompt_rule
        assert has_prompt_rule("mage") is True
        assert not any(has_prompt_rule(name) for name in ("openai", "gemini", "seedream", "mock", "krea"))
        draft = self._same_prompt_on_openai("Acme Charge power bank, as seen on @acme at the airport")
        eligible(self.context)

        def refuse(*_args, **_kwargs):
            raise AssertionError("the dispatch text was built for a supplier without a prompt rule")
        with patch.object(paid_execution, "dispatch_prompt", refuse):
            assert self._resolve(draft)["prompt"].endswith("at the airport")

    def test_a_mage_draft_without_a_prompt_is_refused(self):
        # A draft with no ``prompt`` selector: the preview still resolves the selection and refuses it there.
        from app.generation.capabilities import PLATFORM_ADAPTER_REGISTRY
        from app.generation.models import GenerationDraftRecord
        from app.generation.selected_preview import PreviewError, create_preview
        self._ready()
        draft = self._draft()
        with tenant_session(self.context) as session:
            record = session.get(GenerationDraftRecord, draft["id"])
            record.selectors_json = {}
        for registry in (None, PLATFORM_ADAPTER_REGISTRY):
            with tenant_session(self.context) as session, pytest.raises(PreviewError) as refused:
                create_preview(session, self.context, draft["id"], draft["revision"], adapter_registry=registry)
            assert refused.value.code == "prompt_invalid"

    def test_a_budget_refusal_reaches_the_page_with_its_params(self):
        self._ready()
        self.prices({"mage": {model: {"1K": "6", "2K": "6"} for model in MODELS}})
        refused = self._preview(self._draft())
        assert refused.status_code == 422, refused.text
        body = refused.json()
        assert body["code"] == "budget_exceeded"
        assert body["params"] == {"limit": "5", "amount": "6", "currency": "USD"}

    # -- through the deferred path ----------------------------------------------------------------

    def test_mage_draft_runs_through_the_deferred_path(self):
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = FakeMage()
        with pytest.raises(StillWaiting) as waiting:
            self._run(fake, job_id, item_id)
        assert waiting.value.retry_after == 4.0
        assert self._item(item_id).state == "running"
        fake.status(completed())
        self._run(fake, job_id, item_id)
        assert self._item(item_id).state == "succeeded"
        [generate] = fake.generate_calls()
        assert generate.headers["idempotency-key"] == item_id
        assert generate.headers["authorization"] == "Bearer mage-test-key"
        events = self._events(item_id)
        assert [e.event_type for e in events] == ["dispatch_started", "provider_accepted", "usage_reported",
                                                  "response_received"]
        assert events[0].payload_json["provider"] == "mage"
        assert events[1].request_id == RID
        assert events[1].payload_json["handle"] == {"status_url": STATUS_URL}
        assert events[2].payload_json == {"usage": {"unit": "gems", "amount": "64", "usd": "0.064"}}
        with tenant_session(self.context) as session:
            attempt = session.scalar(select(ProviderCallAttemptRecord).where(
                ProviderCallAttemptRecord.workspace_id == self.context.workspace_id,
                ProviderCallAttemptRecord.run_item_id == item_id))
            assert (attempt.provider, attempt.model) == ("mage", "mango-v4")
        assert self._reservations(item_id) == ["settled"]
        assert "mage-test-key" not in json.dumps([e.payload_json for e in events])

    def _stored_after_a_run(self, picture):
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = FakeMage(**{f"GET {RESULT_URL}": answer(200, content=picture)})
        with pytest.raises(StillWaiting):
            self._run(fake, job_id, item_id)
        fake.status(completed())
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

    def test_a_mage_picture_off_the_chosen_ratio_is_fitted_and_recorded(self):
        buffer = io.BytesIO()
        Image.new("RGB", (896, 1152), (30, 160, 60)).save(buffer, format="JPEG")
        picture = buffer.getvalue()
        stored, events = self._stored_after_a_run(picture)
        with Image.open(io.BytesIO(stored)) as image:
            assert (image.format, image.size) == ("JPEG", (896, 1120))
        fit = events["response_received"]["canvas_fit"]
        assert (fit["policy"], fit["aspect_ratio"], fit["provider_width"], fit["provider_height"]) == (
            "blur-pad-v1", "4:5", 896, 1152)
        assert (fit["width"], fit["height"]) == (896, 1120)
        assert fit["provider_output_sha256"] == hashlib.sha256(picture).hexdigest()
        assert "canvas_fit" not in events["dispatch_started"]

    def test_a_mage_picture_in_the_chosen_ratio_is_stored_byte_for_byte(self):
        stored, events = self._stored_after_a_run(OUTPUT)
        assert stored == OUTPUT
        assert "canvas_fit" not in events["response_received"]

    def test_the_text_sent_to_mage_has_no_frame_note(self):
        from app.generation.paid_execution import dispatch_prompt
        frozen = {"product": {"content": {"name": "Acme Charge 65W"}}, "prompt": "A charger on a desk.",
                  "format": {"aspect_ratio": "4:5", "variants": 1}}
        assert "Frame:" not in dispatch_prompt(frozen, 0, "mage")
        assert "Frame:" in dispatch_prompt(frozen, 0, "openai")

    def test_a_refused_mage_submit_releases_the_reservation(self):
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = FakeMage(**{f"POST {BASE}/mango/generate": answer(402, {"error": {
            "code": "insufficient_gems", "message": "few"}})})
        self._run(fake, job_id, item_id)
        item = self._item(item_id)
        assert item.state == "failed"
        assert item.error_summary.startswith("provider_rejected: quota_exhausted"), item.error_summary
        assert self._reservations(item_id) == ["released"]
        assert len(fake.generate_calls()) == 1

    def test_a_failed_mage_generation_that_was_refunded_releases_the_reservation(self):
        self._ready()
        job_id, item_id, _ = self._queued_item()
        fake = FakeMage()
        fake.status(failed({"mode": "gems", "gems_charged": 64, "gems_refunded": 64}))
        self._run(fake, job_id, item_id)
        item = self._item(item_id)
        assert item.state == "failed"
        assert item.error_summary == "provider_reported_failure: mage_generation_failed"
        assert self._reservations(item_id) == ["released"]

    def test_mage_offers_no_image_tools(self):
        for model in MODELS:
            assert image_tools.supported_tools("mage", model) == []
            for kind, extra in (("upscale", {"scale": 2}), ("remove_background", {}),
                                ("erase", {"region": {"x": 0.1, "y": 0.1, "width": 0.2, "height": 0.2}})):
                with pytest.raises(ValueError):
                    image_tools.validate_tool({"kind": kind, "source_width": 80, "source_height": 100, **extra},
                                              "mage", model)
        assert "upscale" in image_tools.supported_tools("openai", config.OPENAI_IMAGE_MODEL)

    # -- the Run page's "retry failed items" -------------------------------------------------------

    def test_a_retried_mage_item_is_never_submitted_twice(self):
        from app.generation.recovery_preview import (RecoveryPreviewError, consume_recovery_preview,
                                                     create_recovery_preview)
        from app.generation.run_queries import get_run
        self.outcomes = {}
        for label, billing, reservation_after_failure in (
            ("refunded", {"mode": "gems", "gems_charged": 64, "gems_refunded": 64}, "released"),
            ("charged", {"mode": "gems", "gems_charged": 64}, "settled"),
        ):
            with self.subTest(label):
                self.context = self._make_context()
                self.product = self._product_id(self.context)
                self._ready()
                job_id, item_id, run_id = self._queued_item()
                fake = FakeMage()
                fake.status(failed(billing))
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
                fake.status(completed())
                for job in filter(None, (retry_job, job_id)):   # the retry, if admitted, then the old Job again
                    try:
                        self._run(fake, job, item_id)
                    except StillWaiting:
                        pass
                item = self._item(item_id)
                self.outcomes[label] = (refused, item.state, item.error_summary, self._reservations(item_id))
                # Today the retry is refused before anything is queued: the other path's list prices name no Mage
                # model, so the new reservation cannot be quoted. Whatever the reason, the item is never sent again.
                assert self.outcomes[label] == ("unpriced_call", "failed", "provider_reported_failure: "
                                                "mage_generation_failed", [reservation_after_failure])
                assert len(fake.generate_calls()) == 1, self.outcomes[label]


class TestMageCorrection(revisions.RevisionFixtures):
    """"Make it again with my notes" (按意见重出) on an ad made with OpenAI, choosing Mage this time."""

    def tool(self, asset_version_id):
        """An upscale for this image, sized as the image really is."""
        import io
        from PIL import Image
        from app.generation.paid_execution import asset_blob_ref
        from app.marketing.blob_read import read_committed
        with tenant_session(self.context) as session:
            ref = asset_blob_ref(session, self.context, asset_version_id)
        with Image.open(io.BytesIO(asyncio.run(read_committed(self.blobs, ref, 20 * 1024 * 1024)))) as image:
            width, height = image.size
        return {"kind": "upscale", "source_width": width, "source_height": height, "scale": 2}

    def test_correction_with_mage_sends_the_ad_image_as_a_reference(self):
        project = self.checked_ads("byok")
        bind(self.context, self.owner_ctx(self.context), "mage")
        patcher = patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps({
            **json.loads(config.GENERATION_MAX_COSTS_JSON), "mage": PRICES["mage"]}))
        patcher.start()
        self.addCleanup(patcher.stop)
        old = self.ads(project)["c1_1"]
        # Mage offers no image tools: preparing one with Mage is refused before any draft exists.
        refused = self.feedback(project, "c1_1", note="", provider="mage", model="mango-v4",
                                image_tool=self.tool(old["asset_version_id"]), expect=422)
        assert refused["code"] == "image_tool_unsupported"
        prepared = self.feedback(project, "c1_1", provider="mage", model="mango-v4")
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
            source_sha = session.get(AssetVersionRecord, old["asset_version_id"]).content_sha256
        fake = FakeMage()
        fake.status(completed())
        asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs, adapter=fake.provider))
        assert len(fake.generate_calls()) == 1
        assert fake.uploads, "no reference was uploaded"
        assert hashlib.sha256(fake.uploads[0]).hexdigest() == source_sha
        body = json.loads(fake.generate_calls()[0].content)
        assert body["image"] == "https://cdn.example/ref1"
        # A picture Mage made can still be processed with OpenAI's image tools.
        made = next(ad for ad in self.read_ideas(project)["ads"] if ad["origin"] == "corrected")
        tool = self.tool(made["asset_version_id"])
        processed = self.feedback(project, asset_version_id=made["asset_version_id"], note="",
                                  provider="openai", model=config.OPENAI_IMAGE_MODEL, image_tool=tool)
        assert processed["kind"] == "image_tool"


@pytest.mark.parametrize("model_path", ["app.marketing.api:PrepareGeneration",
                                        "app.marketing.ideas_contracts:PrepareIdeasGeneration"])
def test_the_prepare_requests_accept_mage_and_still_refuse_an_unknown_supplier(model_path):
    import importlib
    from pydantic import ValidationError
    module, _, name = model_path.partition(":")
    request = getattr(importlib.import_module(module), name)
    assert request.model_validate({"provider": "mage", "model": "mango-v4"}).provider == "mage"
    with pytest.raises(ValidationError):
        request.model_validate({"provider": "northpeak-images", "model": "mango-v4"})
