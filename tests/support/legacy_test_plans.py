"""Shared API-suite fixtures, and the rows a legacy test plan left behind (#410).

``PlanFixtures`` is the base of the suites that drive real HTTP routes and
the real Worker for one Workspace: a published product, a Worker drain, a
bound OpenAI key and a fake OpenAI behind the governed ``llm_chat`` client.

The guided "set the ad test" flow that drafted test plans and ran their
stages (``app/plans``) is deleted. Its tables stay, and four things still
read the rows: the tagging vocabulary and placement of external creatives,
learnings attribution, the creative recipe of a Run a plan submitted, and
competitor tagging. Nothing can create such rows any more, so
``_ready_plan`` inserts one plan in the shape the deleted code wrote for
this fixture product (recorded from its mock drafter, ``mock-plan-drafter/v2``,
before the deletion), and ``_run`` submits the plan's sample Run through the
generation commands that still exist, the way the deleted stage command did.

Importing ad results went the same way: ``_import_results`` inserts one
committed import and its observations, the rows the deleted commit wrote,
and ``_snapshot`` runs the learnings computation that is kept over them.
"""
from __future__ import annotations

import asyncio
import hashlib
import itertools
import tempfile
import uuid
from datetime import date
from decimal import Decimal

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import select

from tests.support.library_fixtures import LibraryFixtures
from tests.support.queue_hygiene import cancel_workspace_jobs, quarantine_foreign_jobs

from app.adapters.blob_store_local import LocalFileBlobStore
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import (
    AdTestPlanDirectionRecord,
    AdTestPlanRecord,
    AdTestPlanRunRecord,
    AuditEventRecord,
    ProductRecord,
    ResultImportRecord,
    ResultObservationRecord,
    new_id,
    utcnow,
)
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import LocalKmsAdapter
from app.entitlements.models import EntitlementProjectionRecord
from app.external_creatives import plan_template
from app.generation.draft import create_draft, get_draft
from app.generation.models import RunItemRecord
from app.generation.planner import TEST_PLANNER_VERSION
from app.generation.preview import create_preview
from app.generation.submission import submit_generation
from app.learnings.attribution import ProductAttribution, parse_signature
from app.learnings.service import compute_snapshot
from app.library import service as library
from app.library.contracts import ENTRY_PRODUCT, ROLE_MEMBER
from app.main import app
from app.platform.http_identity import request_tenant_context
from app.platform.tenancy import TenantContext
from app.providers.dispatch import ExternalCallCoordinator
from app.providers.llm_chat import LlmChatClient
from app.providers.llm_mock import MockLlmChatAdapter
from app.providers.openai_chat import OpenAIChatAdapter
from app.worker_runtime import WorkerRuntime

PROTECTOR = LocalKmsAdapter.local_only()
PRODUCT_NAME = "VoltNest 充电桩"
SELLING_POINTS = ["10 分钟快充", "IP65 防水", "App 远程预约"]
AUDIENCES = [
    {"who": "新能源车主", "why": "想在家里快速充电", "pain": "公共桩排队"},
    {"who": "别墅业主", "why": "车库改造", "pain": "布线麻烦"},
]

#: The factor catalog the mock drafter wrote: (key, label, ((value label, English fragment), ...)).
_FACTORS = (
    ("scene", "场景", (
        ("居家日常", "bright cozy home living room, natural daylight"),
        ("户外出行", "outdoor urban street scene, golden hour"),
        ("办公桌面", "clean modern office desk, soft daylight"),
        ("棚拍特写", "studio macro close-up, seamless backdrop"),
    )),
    ("angle", "文案切入", (
        ("痛点对比", "before-and-after split composition showing the problem solved"),
        ("卖点直给", "hero product shot with one clear feature callout area"),
    )),
    ("people", "人物", (
        ("真人使用", "a real person naturally using the product, candid"),
        ("纯产品", "product only, no people, minimal props"),
    )),
)
#: One direction per selling point; each compares two scenes, both angles and both people values.
_DIRECTION_SCENES = (("scene-1", "scene-2"), ("scene-2", "scene-3"), ("scene-3", "scene-4"))
#: What the planner picked for the sample stage: one combination per direction.
SAMPLE_SIGNATURES = (
    "direction=dir-1|angle=angle-1|people=people-1|scene=scene-1",
    "direction=dir-2|angle=angle-2|people=people-2|scene=scene-2",
    "direction=dir-3|angle=angle-1|people=people-2|scene=scene-3",
)


def _factor_catalog() -> list[dict]:
    return [
        {
            "key": key,
            "label": label,
            "values": [
                {
                    "id": f"{key}-{index}", "label": value_label, "negative_fragments": [],
                    "positive_fragments": [fragment], "proposed_by": "ai",
                }
                for index, (value_label, fragment) in enumerate(values, start=1)
            ],
        }
        for key, label, values in _FACTORS
    ]


def _directions() -> list[dict]:
    scene_labels = {f"scene-{index}": label for index, (label, _f) in enumerate(_FACTORS[0][2], start=1)}
    rows = []
    for ordinal, (point, scenes) in enumerate(zip(SELLING_POINTS, _DIRECTION_SCENES)):
        key = f"dir-{ordinal + 1}"
        factor_values = {"angle": ["angle-1", "angle-2"], "people": ["people-1", "people-2"], "scene": list(scenes)}
        rows.append({
            "ordinal": ordinal,
            "direction_key": key,
            "title": f"主打「{point}」",
            "what_it_tests": f"验证「{point}」是否比其他方向更能打动新能源车主",
            "hypothesis": f"突出「{point}」的画面会带来更高的点击率",
            "scene_description": f"在{scene_labels[scenes[0]]}等场景中展示{PRODUCT_NAME}，画面聚焦「{point}」",
            "copy_json": {"headline": point, "primary_text": f"{PRODUCT_NAME}：{point}。专为新能源车主设计。"},
            "factor_values_json": factor_values,
            "fragments_json": {
                "negative": ["distorted product shape", "unreadable text"],
                "positive": [f"advertising photograph of the product, emphasising selling point {ordinal + 1}"],
            },
            "combination_signatures_json": [
                f"direction={key}|angle={angle}|people={people}|scene={scene}"
                for angle, people, scene in itertools.product(
                    factor_values["angle"], factor_values["people"], factor_values["scene"],
                )
            ],
        })
    return rows


class PlanFixtures(LibraryFixtures):
    def setUp(self) -> None:
        self.ctx = self._make_context(role=ROLE_MEMBER, actor="member_a")
        self.addCleanup(cancel_workspace_jobs, self.ctx.workspace_id)
        self.current = self.ctx
        app.dependency_overrides[request_tenant_context] = lambda: self.current
        self.addCleanup(app.dependency_overrides.pop, request_tenant_context, None)
        self.client = TestClient(app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)
        self.blob_root = tempfile.TemporaryDirectory(prefix="marketai-plans-")
        self.addCleanup(self.blob_root.cleanup)
        #: The governed llm_chat client the Worker calls a real provider with
        #: (a fake OpenAI; see ``_use_fake_openai``).
        self.llm_client = None
        self.openai_requests: list = []
        self.openai_answers: list = []

    # -- helpers ----------------------------------------------------------

    def _headers(self, key: str | None = None, **extra) -> dict:
        return {"Idempotency-Key": key or f"ik-{uuid.uuid4().hex}", **extra}

    def _product(self, ctx: TenantContext | None = None, *, points: list[str] | None = None) -> str:
        ctx = ctx or self.ctx
        content = {
            "name": PRODUCT_NAME,
            "description": "家用 7kW 交流充电桩",
            "audience": "有私家车位的电动车车主",
            "selling_points": list(points or SELLING_POINTS),
            "audiences": [dict(card) for card in AUDIENCES],
        }
        entry = library.create_entry(ctx, entry_type=ENTRY_PRODUCT, display_name=content["name"], content=content)
        revision = entry["draft"]["revision"]
        report = library.validate_draft(ctx, entry["id"], expected_revision=revision)
        self.assertTrue(report["ok"], report)
        library.publish(
            ctx, entry["id"], revision,
            acknowledged_warnings=[item["code"] for item in report.get("warnings") or []],
        )
        with tenant_session(ctx) as session:
            return session.scalars(
                select(ProductRecord.id).where(
                    ProductRecord.workspace_id == ctx.workspace_id,
                    ProductRecord.product_profile_entry_id == entry["id"],
                )
            ).one()

    def _drain(self) -> None:
        quarantine_foreign_jobs(self.ctx.workspace_id)
        runtime = WorkerRuntime(owner=f"plans-{uuid.uuid4().hex[:6]}")
        runtime.blob_store = LocalFileBlobStore(
            root=self.blob_root.name, public_base_url="http://blob.test", signing_secret=b"test-secret",
        )
        if self.llm_client is not None:
            runtime._llm_chat_client = self.llm_client
        for _ in range(200):
            if not asyncio.run(runtime.run_once()):
                break

    def _audits(self, event_type: str) -> list[AuditEventRecord]:
        with tenant_session(self.ctx) as session:
            rows = list(session.scalars(
                select(AuditEventRecord).where(
                    AuditEventRecord.workspace_id == self.ctx.workspace_id,
                    AuditEventRecord.event_type == event_type,
                )
            ))
            for row in rows:
                session.expunge(row)
            return rows

    def _items(self, run_id: str) -> list[RunItemRecord]:
        with tenant_session(self.ctx) as session:
            rows = list(session.scalars(
                select(RunItemRecord).where(
                    RunItemRecord.workspace_id == self.ctx.workspace_id,
                    RunItemRecord.generation_run_id == run_id,
                )
            ))
            for row in rows:
                session.expunge(row)
            return rows

    def _bind_openai(self) -> None:
        owner = self.owner_ctx(self.ctx)
        with tenant_session(owner) as session:
            session.merge(EntitlementProjectionRecord(
                workspace_id=self.ctx.workspace_id,
                entitlement_version=1, lease_sequence=1, projection_version=1,
                semantic_hash="hash_plans", resolved_entitlements_json={"features": ["generation"], "storage.bytes.max": 10 * 1024 ** 3},
            ))
        admin = CredentialAdmin(PROTECTOR)
        with tenant_session(owner) as session:
            meta = admin.create(
                session, owner, credential_key="OPENAI_API_KEY", provider="openai", plaintext=b"sk-ws-own",
            )
            admin.bind(
                session, owner, binding_scope="generation", provider="openai",
                credential_version_id=meta.credential_version_id,
            )

    def _use_fake_openai(self, *answers) -> None:
        """Answer the Worker's governed OpenAI calls with ``answers`` in turn."""
        self.openai_answers = list(answers)
        self.llm_client = fake_openai_llm_client(self.openai_requests, self.openai_answers)

    # -- a legacy test plan, as rows ---------------------------------------

    def _ready_plan(self, *, product_id: str | None = None) -> dict:
        """A ``ready`` plan of the fixture product: three directions, three factors, 24 combinations."""
        ctx = self.current
        product_id = product_id or self._product()
        directions = _directions()
        now = utcnow()
        with tenant_session(ctx) as session:
            product = session.get(ProductRecord, product_id)
            entry = library.get_entry(ctx, product.product_profile_entry_id)
            plan_id = new_id("atp")
            card = AUDIENCES[0]
            session.add(AdTestPlanRecord(
                id=plan_id,
                workspace_id=ctx.workspace_id,
                product_id=product.id,
                product_entry_id=entry["id"],
                product_version_id=entry["current_version_id"],
                goal="explore",
                audience_text=f"{card['who']}：{card['why']}",
                audience_card_index=0,
                scale="sample",
                status="ready",
                revision=1,
                recipe_json={
                    "schema": "test-plan-recipe/v1",
                    "planner_version": TEST_PLANNER_VERSION,
                    "goal": "explore",
                    "product": {
                        "product_id": product.id, "entry_id": entry["id"], "version_id": entry["current_version_id"],
                        "name": PRODUCT_NAME, "description": "家用 7kW 交流充电桩", "selling_points": list(SELLING_POINTS),
                        "audiences": [dict(item) for item in AUDIENCES], "specs": {}, "must_match": [],
                        "reference_version_ids": [],
                    },
                    "audience": {"card": dict(card), "card_index": 0, "text": f"{card['who']}：{card['why']}"},
                    "factors": _factor_catalog(),
                    "constraints": [],
                    "seeds": {"winners": [], "losers": [], "value_verdicts": []},
                    "learnings": None,
                },
                seed_asset_version_ids=[],
                evidence_json={
                    "admission": {"drafting_mode": "mock", "reserved": False},
                    "drafting": {
                        "drafter": "mock", "drafter_version": "mock-plan-drafter/v2", "status": "succeeded",
                        "direction_count": 3, "factor_count": 3, "space_count": 24, "drafted_combinations": 24,
                        "constraint_excluded_count": 0, "auto_widened": [], "duration_ms": 0,
                    },
                },
                request_fingerprint=hashlib.sha256(plan_id.encode()).hexdigest(),
                created_by=ctx.initiator_id,
                created_at=now,
                updated_at=now,
                drafted_at=now,
            ))
            session.flush()
            for direction in directions:
                session.add(AdTestPlanDirectionRecord(
                    id=new_id("atd"), workspace_id=ctx.workspace_id, plan_id=plan_id,
                    removed=False, user_added=False, created_at=now, updated_at=now, **direction,
                ))
        return {
            "plan_id": plan_id,
            "product_id": product_id,
            "status": "ready",
            "directions": [
                {
                    "direction_id": d["direction_key"], "title": d["title"],
                    "scene_description": d["scene_description"], "copy": dict(d["copy_json"]),
                }
                for d in directions
            ],
        }

    def _run(self, plan_id: str, stage: str = "sample") -> dict:
        """Submit the plan's sample Run (Mock): template version, draft, preview, submission, the stage row."""
        self.assertEqual(stage, "sample", "only the sample stage is recorded")
        ctx = self.current
        entry_id = plan_template.ensure_template_entry(ctx, plan_id)
        with tenant_session(ctx) as session:
            plan = session.get(AdTestPlanRecord, plan_id)
            directions = list(session.scalars(
                select(AdTestPlanDirectionRecord)
                .where(AdTestPlanDirectionRecord.plan_id == plan_id)
                .order_by(AdTestPlanDirectionRecord.ordinal)
            ))
            content = plan_template.template_content(plan, directions)
            product_id = plan.product_id
            space = [signature for direction in directions for signature in direction.combination_signatures_json]
        draft = library.get_entry(ctx, entry_id).get("draft") or {}
        revision = int(draft.get("revision") or 1)
        if (draft.get("content") or {}) != content:
            revision = int(library.save_draft(ctx, entry_id, content, revision)["revision"])
        version = library.publish(ctx, entry_id, revision)

        rules, fingerprints = [], {}
        for signature in space:
            direction_key, cells = parse_signature(signature)
            dimensions = {f"{entry_id}:{key}": value for key, value in {"direction": direction_key, **cells}.items()}
            fingerprints[":".join(f"{key}={dimensions[key]}" for key in sorted(dimensions))] = signature
            if signature not in SAMPLE_SIGNATURES:
                rules.append({"dimensions": dimensions, "reason": "not_in_stage"})
        defaults = {
            "provider": "mock", "model": "mock-v1", "execution_mode": "mock", "aspect_ratio": "1:1",
            "variants": {"sample": 1, "small": 2, "full": 2}, "revision": 0, "source": "computed",
        }
        row_id = new_id("atr")
        now = utcnow()
        with tenant_session(ctx) as session:
            generation_draft = create_draft(
                session, ctx,
                product_id=product_id,
                provider=defaults["provider"],
                model=defaults["model"],
                execution_mode=defaults["execution_mode"],
                combination_strategy={
                    "kind": "full",
                    "test_plan": {
                        "test_plan_id": plan_id, "stage": "sample", "scale": "sample",
                        "planner_version": TEST_PLANNER_VERSION,
                    },
                },
                format_config={"aspect_ratio": "1:1", "variants_per_combination": 1},
                exclusions={"rules": rules},
                selectors={"dimension_template_ids": [entry_id]},
            )
            preview = create_preview(session, ctx, generation_draft.id, generation_draft.revision)
            projected = (preview.snapshot_json or {}).get("ui_projections") or {}
            self.assertEqual(projected.get("combination_count"), len(SAMPLE_SIGNATURES))
            submitted = submit_generation(
                session, ctx,
                preview_id=preview.id,
                preview_hash=preview.preview_hash,
                expected_draft_revision=get_draft(session, ctx, generation_draft.id).revision,
                idempotency_key=f"test-plan-run:{row_id}",
            )
            session.add(AdTestPlanRunRecord(
                id=row_id,
                workspace_id=ctx.workspace_id,
                plan_id=plan_id,
                stage="sample",
                target_scale="sample",
                status="submitted",
                plan_revision=1,
                defaults_json=defaults,
                selection_json={
                    "target_scale": "sample",
                    "space": space,
                    "selected": list(SAMPLE_SIGNATURES),
                    "remaining": list(SAMPLE_SIGNATURES),
                    "reused": [],
                    "counts": {
                        "combinations": 3, "reused_combinations": 0, "variants": 1, "images": 3,
                        "max_cost": {"amount": "0", "currency": "USD"},
                    },
                    "fingerprints": fingerprints,
                    "preview": {
                        "call_count": projected.get("call_count"),
                        "combination_count": projected.get("combination_count"),
                        "maximum_cost": projected.get("maximum_cost"),
                        "excluded_count": (projected.get("exclusion_summary") or {}).get("excluded_count"),
                    },
                },
                template_entry_id=entry_id,
                template_version_id=version["id"],
                generation_draft_id=generation_draft.id,
                preview_id=preview.id,
                generation_run_id=submitted["generation_run_id"],
                operation_id=submitted["operation_id"],
                created_by=ctx.initiator_id,
                created_at=now,
                updated_at=now,
            ))
        return {"plan_id": plan_id, "stage": "sample", "status": "submitted", "run_id": submitted["generation_run_id"]}

    # -- results imported for a product, as rows ---------------------------

    def _import_results(self, product_id: str, rows: list[dict], *, currency: str = "USD") -> str:
        """One committed import. Each row: ``asset_version_id``, ``date_start``, ``date_end``, ``impressions``,
        ``clicks``; optionally ``spend``, ``conversions``, ``ad_id``. The partition is the asset's own."""
        ctx = self.current
        now = utcnow()
        import_id = new_id("rimp")
        fingerprint = hashlib.sha256(import_id.encode()).hexdigest()
        with tenant_session(ctx) as session:
            assets = ProductAttribution(session, ctx, product_id).assets
            session.add(ResultImportRecord(
                id=import_id, workspace_id=ctx.workspace_id, product_id=product_id, source="manual",
                status="committed", fingerprint=fingerprint, file_name="", currency=currency,
                rows_json=[], summary_json={"total_rows": len(rows)}, request_fingerprint=fingerprint,
                snapshot_ids_json=[], created_by=ctx.initiator_id, committed_by=ctx.initiator_id,
                created_at=now, committed_at=now,
            ))
            session.flush()
            for row in rows:
                session.add(ResultObservationRecord(
                    id=new_id("robs"), workspace_id=ctx.workspace_id, product_id=product_id, import_id=import_id,
                    source="manual", evidence_mode=assets[row["asset_version_id"]].evidence_mode,
                    asset_version_id=row["asset_version_id"], ad_id=row.get("ad_id") or "",
                    date_start=date.fromisoformat(row["date_start"]), date_end=date.fromisoformat(row["date_end"]),
                    impressions=int(row["impressions"]), clicks=int(row["clicks"]),
                    spend=Decimal(row["spend"]) if row.get("spend") is not None else None,
                    conversions=Decimal(row["conversions"]) if row.get("conversions") is not None else None,
                    currency=currency,
                    row_fingerprint=hashlib.sha256(f"{import_id}:{row}".encode()).hexdigest(),
                    created_at=now,
                ))
        return import_id

    def _snapshot(self, product_id: str, evidence_mode: str) -> dict:
        """Compute (or reuse) the product's learnings snapshot: ``{"snapshot_id", **result}``."""
        with tenant_session(self.current) as session:
            record = compute_snapshot(session, self.current, product_id, evidence_mode)
            return {"snapshot_id": record.id, **record.result_json}


def openai_completion(content: str):
    return httpx.Response(200, json={
        "id": "chatcmpl-plan",
        "model": "gpt-6-luna",
        "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 3000, "completion_tokens": 1500},
    })


def fake_openai_llm_client(requests: list, answers: list) -> LlmChatClient:
    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return answers.pop(0)

    return LlmChatClient(
        coordinator=ExternalCallCoordinator(tenant_session),
        session_factory=tenant_session,
        protector=PROTECTOR,
        adapters={
            "openai": OpenAIChatAdapter(
                base_url="https://openai.test/v1", timeout=5, transport=httpx.MockTransport(handler),
            ),
            "mock": MockLlmChatAdapter(),
        },
    )
