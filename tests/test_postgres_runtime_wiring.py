"""PostgreSQL evidence for the API/Worker runtime cut-over."""
from __future__ import annotations

import os
import unittest
import uuid
from contextlib import contextmanager


OWNER_URL = os.environ.get("DOMAIN_OWNER_DATABASE_URL")
API_URL = os.environ.get("DOMAIN_API_DATABASE_URL")
WORKER_URL = os.environ.get("DOMAIN_WORKER_DATABASE_URL")
CONTEXT_SECRET = os.environ.get("MARKETAI_TENANT_CONTEXT_SECRET")
CONFIGURED = all((OWNER_URL, API_URL, WORKER_URL, CONTEXT_SECRET))


@unittest.skipUnless(
    CONFIGURED,
    "set DOMAIN_OWNER_DATABASE_URL, DOMAIN_API_DATABASE_URL and "
    "DOMAIN_WORKER_DATABASE_URL against a migrated domain database",
)
class PostgresRuntimeWiringTests(unittest.TestCase):
    def test_signed_initial_snapshot_bootstraps_empty_workspace_once(self):
        import asyncio
        import hashlib
        import hmac
        import json
        from concurrent.futures import ThreadPoolExecutor
        from datetime import datetime, timedelta, timezone
        from sqlalchemy.orm import sessionmaker
        from app.entitlements.projection import EntitlementProjectionModule

        workspace = "ws_initial_" + uuid.uuid4().hex
        snapshot = "snapshot_" + uuid.uuid4().hex
        now = datetime.now(timezone.utc)
        key = b"isolated-provisioning-regression-only"
        header = {"schema_version": 2, "signature_key_id": "test", "signature_algorithm": "hmac-sha256"}
        payload = {"snapshot_id": snapshot, "workspace_id": workspace, "workspace_name": "Empty workspace",
            "authorization_epoch": 0, "entitlement_version": 1, "lease_sequence": 1, "projection_version": 1,
            "lifecycle": "provisioning", "suspended": False,
            "entitlement_snapshot": {"plan_version_id": "isolated-test-plan", "source_refs": [],
                "period_start": now.isoformat(), "period_end": (now + timedelta(days=30)).isoformat(),
                "period_anchor": now.isoformat(), "resolved_entitlements": {"controlled_mock": True},
                "restriction_summary": [], "semantic_hash": "initial-test", "issued_at": now.isoformat(),
                "valid_until": (now + timedelta(hours=1)).isoformat(), "audit_event_id": "isolated-test"}}
        content = {"protected_header": header, "payload": payload}
        signature = hmac.new(key, json.dumps(content, sort_keys=True, separators=(",", ":")).encode(), hashlib.sha256).hexdigest()
        raw = json.dumps({**content, "signature": signature}).encode()
        module = EntitlementProjectionModule(sessionmaker(bind=self.api), {"test": key})
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(lambda _: asyncio.run(module.ingest(raw, delivery_kind="push")).value, range(2)))
        self.assertEqual(sorted(results), ["applied", "duplicate"])
        with self.owner.connect() as connection:
            self.assertEqual(connection.scalar(self.text("SELECT lifecycle FROM workspaces WHERE id=:w"), {"w": workspace}), "provisioning")
            self.assertEqual(connection.scalar(self.text("SELECT count(*) FROM entitlement_snapshot_inbox WHERE workspace_id=:w"), {"w": workspace}), 1)
            # The contract's Beta guardrail (#126), not the 0 limits that refused every paid call.
            self.assertEqual(connection.scalar(self.text("SELECT per_operation_limit FROM spend_guardrails WHERE workspace_id=:w"), {"w": workspace}), 5)
            self.assertEqual(connection.scalar(self.text("SELECT count(*) FROM products WHERE workspace_id=:w"), {"w": workspace}), 0)

    @classmethod
    def setUpClass(cls) -> None:
        from sqlalchemy import create_engine, text

        cls.text = staticmethod(text)
        cls.workspace = f"ws_dispatch_{uuid.uuid4().hex[:8]}"
        cls.job_id = f"job_{uuid.uuid4().hex}"
        cls.owner = create_engine(OWNER_URL, future=True)
        cls.api = create_engine(API_URL, future=True)
        cls.worker = create_engine(WORKER_URL, future=True)
        with cls.owner.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO workspaces "
                    "(id, name, default_currency, authorization_epoch, lifecycle, budget_currency, created_at) "
                    "VALUES (:id, :id, 'USD', 17, 'active', 'USD', now())"
                ),
                {"id": cls.workspace},
            )

    @classmethod
    def tearDownClass(cls) -> None:
        with cls.owner.begin() as connection:
            connection.execute(
                cls.text(
                    "ALTER TABLE audit_events DISABLE TRIGGER audit_events_reject_mutation"
                )
            )
            connection.execute(
                cls.text("DELETE FROM audit_events WHERE workspace_id = :workspace"),
                {"workspace": cls.workspace},
            )
            connection.execute(
                cls.text(
                    "ALTER TABLE audit_events ENABLE TRIGGER audit_events_reject_mutation"
                )
            )
            connection.execute(
                cls.text("DELETE FROM jobs WHERE workspace_id = :workspace"),
                {"workspace": cls.workspace},
            )
            connection.execute(
                cls.text("DELETE FROM workspaces WHERE id = :workspace"),
                {"workspace": cls.workspace},
            )
        cls.worker.dispose()
        cls.api.dispose()
        cls.owner.dispose()

    @staticmethod
    def _scope(connection, workspace: str, epoch: int) -> None:
        from app.platform.tenancy import TenantContext, tenant_context_signature

        context = TenantContext(
            workspace_id=workspace,
            role="owner",
            initiator_id="runtime-test",
            authorization_epoch=epoch,
        )
        connection.execute(
            PostgresRuntimeWiringTests.text(
                "SELECT set_config('marketai.workspace_id', :workspace, true)"
            ),
            {"workspace": workspace},
        )
        connection.execute(
            PostgresRuntimeWiringTests.text(
                "SELECT set_config('marketai.authorization_epoch', :epoch, true)"
            ),
            {"epoch": str(epoch)},
        )
        connection.execute(
            PostgresRuntimeWiringTests.text(
                "SELECT set_config('marketai.context_signature', :signature, true)"
            ),
            {"signature": tenant_context_signature(context, CONTEXT_SECRET)},
        )

    def test_projection_repair_can_create_a_missing_workspace(self) -> None:
        workspace = f"ws_projection_{uuid.uuid4().hex[:8]}"
        try:
            with self.api.begin() as connection:
                applied = connection.scalar(
                    self.text(
                        "SELECT marketai_apply_workspace_projection("
                        ":id, :name, 3, 5, false, 7, :currency)"
                    ),
                    {"id": workspace, "name": "Projection repair", "currency": "USD"},
                )
            self.assertTrue(applied)

            with self.owner.connect() as connection:
                row = connection.execute(
                    self.text(
                        "SELECT name, default_currency, lifecycle, budget_currency, "
                        "authorization_epoch, entitlement_version, projection_version "
                        "FROM workspaces WHERE id = :id"
                    ),
                    {"id": workspace},
                ).one()
            self.assertEqual(
                tuple(row),
                ("Projection repair", "USD", "active", "USD", 3, 5, 7),
            )

            with self.api.begin() as connection:
                applied = connection.scalar(
                    self.text(
                        "SELECT marketai_apply_workspace_projection("
                        ":id, :name, 4, 6, true, 8, :currency)"
                    ),
                    {"id": workspace, "name": "Projection updated", "currency": "EUR"},
                )
            self.assertTrue(applied)

            with self.owner.connect() as connection:
                updated = connection.execute(
                    self.text(
                        "SELECT name, default_currency, lifecycle, budget_currency "
                        "FROM workspaces WHERE id = :id"
                    ),
                    {"id": workspace},
                ).one()
            self.assertEqual(
                tuple(updated),
                ("Projection updated", "EUR", "suspended", "EUR"),
            )
        finally:
            with self.owner.begin() as connection:
                connection.execute(
                    self.text("DELETE FROM workspaces WHERE id = :id"),
                    {"id": workspace},
                )

    def test_worker_claim_restores_the_frozen_request_identity(self) -> None:
        with self.api.begin() as connection:
            self._scope(connection, self.workspace, 17)
            connection.execute(
                self.text(
                    "INSERT INTO jobs (id, workspace_id, initiator_id, initiator_role,"
                    " request_id, trace_id, authorization_epoch, type, resource_type,"
                    " resource_id, payload_version, payload_json, idempotency_key, state,"
                    " safe_to_retry_after_crash, attempt, max_attempts, error_code,"
                    " error_detail, created_at) VALUES (:id, :workspace, 'user_17',"
                    " 'member', 'req_17', 'trace_17', 17, 'test_runtime_context', '', '',"
                    " 1, '{}', :key, 'queued', true, 0, 3, '', '', now())"
                ),
                {
                    "id": self.job_id,
                    "workspace": self.workspace,
                    "key": f"runtime-context:{self.job_id}",
                },
            )

        with self.worker.begin() as connection:
            claimed = connection.execute(
                self.text("SELECT * FROM marketai_claim_next_job_v2('runtime-test', 60)")
            ).mappings().one()

        self.assertEqual(claimed["job_id"], self.job_id)
        self.assertEqual(claimed["workspace_id"], self.workspace)
        self.assertEqual(claimed["initiator_id"], "user_17")
        self.assertEqual(claimed["initiator_role"], "member")
        self.assertEqual(claimed["request_id"], "req_17")
        self.assertEqual(claimed["trace_id"], "trace_17")
        self.assertEqual(claimed["authorization_epoch"], 17)
        with self.owner.connect() as connection:
            leased = connection.execute(
                self.text(
                    "SELECT initiator_id, initiator_role, executor FROM audit_events "
                    "WHERE event_type = 'job.leased' AND resource_id = :id"
                ),
                {"id": self.job_id},
            ).one()
        self.assertEqual(tuple(leased), ("user_17", "member", "system:worker"))

        with self.worker.begin() as connection:
            self._scope(connection, self.workspace, 17)
            changed = connection.execute(
                self.text(
                    "UPDATE jobs SET state = 'running' WHERE id = :id AND lease_owner = 'runtime-test'"
                ),
                {"id": self.job_id},
            )
            self.assertEqual(changed.rowcount, 1)

    def test_expired_launch_job_marks_queued_operation_uncertain_atomically(self) -> None:
        operation_id = f"op_launch_crash_{uuid.uuid4().hex}"
        job_id = f"job_launch_crash_{uuid.uuid4().hex}"
        with self.owner.begin() as connection:
            connection.execute(
                self.text(
                    "INSERT INTO operation_records "
                    "(id, workspace_id, initiator_id, command_type, state, "
                    "created_at, updated_at) VALUES "
                    "(:id, :workspace, 'launch-user', 'launch.execute', "
                    "'queued', now(), now())"
                ),
                {"id": operation_id, "workspace": self.workspace},
            )
            connection.execute(
                self.text(
                    "INSERT INTO jobs "
                    "(id, workspace_id, initiator_id, initiator_role, request_id, "
                    "trace_id, authorization_epoch, type, resource_type, resource_id, "
                    "payload_version, payload_json, idempotency_key, state, "
                    "safe_to_retry_after_crash, attempt, max_attempts, error_code, "
                    "error_detail, lease_owner, lease_expires_at, operation_id, created_at) "
                    "VALUES (:id, :workspace, 'launch-user', 'owner', 'req-launch', "
                    "'trace-launch', 17, 'launch_provisioning', 'launch_provisioning', "
                    ":operation, 1, json_build_object("
                    "'operation_id', CAST(:operation_payload AS varchar(64))), "
                    ":key, 'running', false, 1, 3, '', '', 'dead-worker', "
                    "now() - interval '1 minute', :operation, now())"
                ),
                {
                    "id": job_id,
                    "workspace": self.workspace,
                    "operation": operation_id,
                    "operation_payload": operation_id,
                    "key": f"launch-crash:{job_id}",
                },
            )

        try:
            with self.worker.begin() as connection:
                connection.execute(
                    self.text(
                        "SELECT * FROM marketai_claim_next_job_v2('launch-reaper', 60)"
                    )
                ).mappings().first()

            with self.owner.connect() as connection:
                job = connection.execute(
                    self.text(
                        "SELECT state, error_code, lease_owner, lease_expires_at "
                        "FROM jobs WHERE id = :id"
                    ),
                    {"id": job_id},
                ).one()
                operation_state = connection.scalar(
                    self.text("SELECT state FROM operation_records WHERE id = :id"),
                    {"id": operation_id},
                )
                events = connection.execute(
                    self.text(
                        "SELECT from_state, to_state FROM operation_state_events "
                        "WHERE operation_id = :id ORDER BY created_at, id"
                    ),
                    {"id": operation_id},
                ).all()
                audit_count = connection.scalar(
                    self.text(
                        "SELECT count(*) FROM audit_events "
                        "WHERE event_type = 'job.uncertain' AND resource_id = :id"
                    ),
                    {"id": job_id},
                )
            self.assertEqual(tuple(job), ("uncertain", "paid_call_outcome_unknown", None, None))
            self.assertEqual(operation_state, "uncertain")
            # Both transitions share the dispatcher's one ``checked_at``
            # timestamp and their append-only IDs are hashes, so PostgreSQL
            # promises no causal order for ``ORDER BY created_at, id``. The
            # complete transition set plus the final state is the invariant.
            self.assertCountEqual(
                [tuple(event) for event in events],
                [("queued", "running"), ("running", "uncertain")],
            )
            self.assertEqual(audit_count, 1)
        finally:
            with self.owner.begin() as connection:
                connection.execute(
                    self.text(
                        "ALTER TABLE audit_events DISABLE TRIGGER audit_events_reject_mutation"
                    )
                )
                connection.execute(
                    self.text("DELETE FROM audit_events WHERE resource_id = :id"),
                    {"id": job_id},
                )
                connection.execute(
                    self.text(
                        "ALTER TABLE audit_events ENABLE TRIGGER audit_events_reject_mutation"
                    )
                )
                connection.execute(
                    self.text("DELETE FROM jobs WHERE id = :id"), {"id": job_id}
                )
                connection.execute(
                    self.text(
                        "ALTER TABLE operation_state_events DISABLE TRIGGER "
                        "operation_state_events_reject_mutation"
                    )
                )
                connection.execute(
                    self.text("DELETE FROM operation_records WHERE id = :id"),
                    {"id": operation_id},
                )
                connection.execute(
                    self.text(
                        "ALTER TABLE operation_state_events ENABLE TRIGGER "
                        "operation_state_events_reject_mutation"
                    )
                )

    def test_worker_dispatch_rejects_a_stale_authorization_epoch(self) -> None:
        stale_job = f"job_stale_{uuid.uuid4().hex}"
        with self.api.begin() as connection:
            self._scope(connection, self.workspace, 17)
            connection.execute(
                self.text(
                    "INSERT INTO jobs (id, workspace_id, initiator_id, initiator_role,"
                    " request_id, trace_id, authorization_epoch, type, resource_type,"
                    " resource_id, payload_version, payload_json, idempotency_key, state,"
                    " safe_to_retry_after_crash, attempt, max_attempts, error_code,"
                    " error_detail, created_at) VALUES (:id, :workspace, 'revoked_user',"
                    " 'member', 'req_stale', 'trace_stale', 17, 'test_stale_context', '', '',"
                    " 1, '{}', :key, 'queued', true, 0, 3, '', '', now())"
                ),
                {
                    "id": stale_job,
                    "workspace": self.workspace,
                    "key": f"stale-context:{stale_job}",
                },
            )

        try:
            with self.owner.begin() as connection:
                connection.execute(
                    self.text(
                        "UPDATE workspaces SET authorization_epoch = 18 WHERE id = :workspace"
                    ),
                    {"workspace": self.workspace},
                )
            with self.worker.begin() as connection:
                claimed = connection.execute(
                    self.text("SELECT * FROM marketai_claim_next_job_v2('stale-test', 60)")
                ).mappings().first()
            self.assertIsNone(claimed)
            with self.owner.connect() as connection:
                state, code = connection.execute(
                    self.text("SELECT state, error_code FROM jobs WHERE id = :id"),
                    {"id": stale_job},
                ).one()
            self.assertEqual(state, "failed")
            self.assertEqual(code, "authorization_epoch_stale")
            with self.owner.connect() as connection:
                rejected = connection.execute(
                    self.text(
                        "SELECT initiator_role, executor FROM audit_events "
                        "WHERE event_type = 'job.authorization_rejected' "
                        "AND resource_id = :id"
                    ),
                    {"id": stale_job},
                ).one()
            self.assertEqual(tuple(rejected), ("member", "system:worker"))
        finally:
            with self.owner.begin() as connection:
                connection.execute(
                    self.text(
                        "UPDATE workspaces SET authorization_epoch = 17 WHERE id = :workspace"
                    ),
                    {"workspace": self.workspace},
                )

    def test_expired_job_cannot_recover_from_another_workspace_asset(self) -> None:
        other = f"ws_recovery_{uuid.uuid4().hex[:8]}"
        product = f"prod_recovery_{uuid.uuid4().hex[:8]}"
        plan = f"plan_recovery_{uuid.uuid4().hex[:8]}"
        run = f"run_recovery_{uuid.uuid4().hex[:8]}"
        asset = f"asset_recovery_{uuid.uuid4().hex[:8]}"
        job = f"job_recovery_{uuid.uuid4().hex}"
        with self.owner.begin() as connection:
            connection.execute(
                self.text(
                    "INSERT INTO workspaces "
                    "(id, name, default_currency, authorization_epoch, lifecycle, budget_currency, created_at) "
                    "VALUES (:id, :id, 'USD', 0, 'active', 'USD', now())"
                ),
                {"id": other},
            )
            connection.execute(
                self.text(
                    "INSERT INTO products (id, workspace_id, name, description, selling_points,"
                    " audience, brand_notes, ref_images, economics, revision, created_at, updated_at)"
                    " VALUES (:id, :workspace, 'Other', '', '[]', '', '', '[]', '{}', 1, now(), now())"
                ),
                {"id": product, "workspace": other},
            )
            connection.execute(
                self.text(
                    "INSERT INTO plans (id, workspace_id, product_id, mode, cap, total_full,"
                    " snapshot_hash, created_at) VALUES (:id, :workspace, :product, 'full',"
                    " 0, 1, :hash, now())"
                ),
                {"id": plan, "workspace": other, "product": product, "hash": "e" * 64},
            )
            connection.execute(
                self.text(
                    "INSERT INTO generation_runs (id, workspace_id, product_id, plan_id, provider,"
                    " model, aspect_ratio, image_size, variants, use_ref, status, total, done,"
                    " failed, est_cost, currency, revision, created_at, updated_at) VALUES"
                    " (:id, :workspace, :product, :plan, 'mock', 'mock', '1:1', '1K', 1,"
                    " false, 'done', 1, 1, 0, 0, 'USD', 1, now(), now())"
                ),
                {"id": run, "workspace": other, "product": product, "plan": plan},
            )
            connection.execute(
                self.text(
                    "INSERT INTO assets (id, workspace_id, product_id, run_id, combo_id, combo_code,"
                    " tags_json, filename, provider, model, prompt, fingerprint, status, error_code,"
                    " error_detail, created_at, updated_at) VALUES (:id, :workspace, :product, :run,"
                    " 'C01', 'A1', '{}', 'other.png', 'mock', 'mock', '', :fingerprint, 'ok', '', '',"
                    " now(), now())"
                ),
                {
                    "id": asset,
                    "workspace": other,
                    "product": product,
                    "run": run,
                    "fingerprint": "f" * 64,
                },
            )

        try:
            with self.api.begin() as connection:
                self._scope(connection, self.workspace, 17)
                connection.execute(
                    self.text(
                        "INSERT INTO jobs (id, workspace_id, initiator_id, initiator_role, request_id,"
                        " trace_id, authorization_epoch, type, resource_type, resource_id, payload_version,"
                        " payload_json, idempotency_key, state, safe_to_retry_after_crash, attempt,"
                        " max_attempts, lease_owner, lease_expires_at, error_code, error_detail, created_at)"
                        " VALUES (:id, :workspace, 'user_17', 'owner', '', '', 17, 'generate_asset', '', '',"
                        " 1, json_build_object('asset_id', CAST(:asset AS text)), :key, 'running', false, 1, 3,"
                        " 'crashed', now() - interval '1 second', '', '', now())"
                    ),
                    {
                        "id": job,
                        "workspace": self.workspace,
                        "asset": asset,
                        "key": f"cross-tenant-recovery:{job}",
                    },
                )

            with self.worker.begin() as connection:
                connection.execute(
                    self.text("SELECT * FROM marketai_claim_next_job_v2('recovery-test', 60)")
                ).mappings().first()

            with self.owner.connect() as connection:
                state, code = connection.execute(
                    self.text("SELECT state, error_code FROM jobs WHERE id = :id"),
                    {"id": job},
                ).one()
            self.assertEqual((state, code), ("uncertain", "paid_call_outcome_unknown"))
        finally:
            with self.owner.begin() as connection:
                connection.execute(self.text("DELETE FROM assets WHERE id = :id"), {"id": asset})
                connection.execute(self.text("DELETE FROM generation_runs WHERE id = :id"), {"id": run})
                connection.execute(self.text("DELETE FROM plans WHERE id = :id"), {"id": plan})
                connection.execute(self.text("DELETE FROM products WHERE id = :id"), {"id": product})
                connection.execute(self.text("DELETE FROM workspaces WHERE id = :id"), {"id": other})

    def test_repository_and_worker_flow_use_their_real_roles(self) -> None:
        import asyncio
        import shutil

        from sqlalchemy.orm import sessionmaker

        from app import store
        from app.adapters.persistence import database
        from app.pipeline import manager
        from app.platform import jobs
        from app.platform.tenancy import TenantContext
        from app.schemas import (
            AngleSchema,
            Combo,
            Dimension,
            DimensionValue,
            GenRequest,
            Plan,
            Product,
        )
        from app.worker_runtime import WorkerRuntime

        @contextmanager
        def runtime_database(target):
            previous_engine = database.engine
            previous_sessions = database.SessionLocal
            previous_jobs_engine = jobs.engine
            database.engine = target
            database.SessionLocal = sessionmaker(
                bind=target, expire_on_commit=False, autoflush=False, future=True
            )
            jobs.engine = target
            try:
                yield
            finally:
                jobs.engine = previous_jobs_engine
                database.SessionLocal = previous_sessions
                database.engine = previous_engine

        suffix = uuid.uuid4().hex[:10]
        product_id = f"prod_runtime_{suffix}"
        context = TenantContext(
            workspace_id=self.workspace,
            role="member",
            initiator_id="user_runtime",
            request_id=f"req_{suffix}",
            trace_id=f"trace_{suffix}",
            authorization_epoch=17,
        )
        product = Product(id=product_id, name="Runtime role flow")
        dimension = Dimension(
            id=f"dim_{suffix}",
            label="Hook",
            values=[
                DimensionValue(
                    id=f"value_{suffix}",
                    label="Role cut-over",
                    prompt_fragment="runtime role cut-over",
                )
            ],
        )
        angles = AngleSchema(product_id=product_id, dimensions=[dimension])
        plan = Plan(
            id=f"plan_{suffix}",
            product_id=product_id,
            mode="full",
            cap=0,
            total_full=1,
            combos=[
                Combo(
                    id="C01",
                    code="A1",
                    values={dimension.id: dimension.values[0].id},
                    tags={dimension.label: dimension.values[0].label},
                )
            ],
        )
        self.addCleanup(shutil.rmtree, store.product_dir(product_id), True)

        with runtime_database(self.api):
            store.save_product(context, product)
            store.save_angles(context, angles)
            store.save_plan(context, plan)
            run = manager.start(
                context,
                product,
                angles,
                plan,
                GenRequest(
                    product_id=product_id,
                    provider="mock",
                    variants=1,
                    use_ref=False,
                ),
            )

        with runtime_database(self.worker):
            self.assertTrue(asyncio.run(WorkerRuntime(owner=f"runtime-{suffix}").run_once()))

        with runtime_database(self.api):
            persisted = store.get_run(context, product_id, run.id)
        self.assertIsNotNone(persisted)
        self.assertEqual(persisted.status, "done")
        self.assertEqual(persisted.done, 1)

        with self.owner.connect() as connection:
            created = connection.execute(
                self.text(
                    "SELECT initiator_id, initiator_role, executor, request_id, trace_id "
                    "FROM audit_events WHERE event_type = 'generation_run.created' "
                    "AND resource_id = :run_id"
                ),
                {"run_id": run.id},
            ).one()
            completed = connection.execute(
                self.text(
                    "SELECT initiator_id, initiator_role, executor, request_id, trace_id "
                    "FROM audit_events WHERE event_type = 'asset.completed' "
                    "AND resource_id = :asset_id"
                ),
                {"asset_id": run.assets[0].id},
            ).one()
        self.assertEqual(
            tuple(created),
            ("user_runtime", "member", "user", context.request_id, context.trace_id),
        )
        self.assertEqual(
            tuple(completed),
            (
                "user_runtime",
                "member",
                "system:worker",
                context.request_id,
                context.trace_id,
            ),
        )

    def test_localization_slow_provider_heartbeats_against_competing_claim(
        self,
    ) -> None:
        """A slow localization call keeps its lease and is never dispatched twice."""
        import asyncio
        from unittest.mock import patch

        from sqlalchemy.orm import sessionmaker

        from app import config
        from app.adapters.persistence import database
        from app.platform import jobs
        from app.worker_runtime import WorkerRuntime

        @contextmanager
        def runtime_database(target):
            previous_engine = database.engine
            previous_sessions = database.SessionLocal
            previous_jobs_engine = jobs.engine
            database.engine = target
            database.SessionLocal = sessionmaker(
                bind=target, expire_on_commit=False, autoflush=False, future=True
            )
            jobs.engine = target
            try:
                yield
            finally:
                jobs.engine = previous_jobs_engine
                database.SessionLocal = previous_sessions
                database.engine = previous_engine

        suffix = uuid.uuid4().hex
        job_id = f"job_localization_heartbeat_{suffix}"
        worker_a = f"localization-heartbeat-a-{suffix}"
        worker_b = f"localization-heartbeat-b-{suffix}"
        with self.api.begin() as connection:
            self._scope(connection, self.workspace, 17)
            connection.execute(
                self.text(
                    "INSERT INTO jobs (id, workspace_id, initiator_id, initiator_role, "
                    "request_id, trace_id, authorization_epoch, type, resource_type, "
                    "resource_id, payload_version, payload_json, idempotency_key, state, "
                    "safe_to_retry_after_crash, attempt, max_attempts, error_code, "
                    "error_detail, created_at) VALUES (:id, :workspace, 'user-heartbeat', "
                    "'member', :request_id, :trace_id, 17, 'localization.edit_attempt', "
                    "'localization_item', :resource_id, 1, "
                    "json_build_object('batch_id', 'batch-heartbeat', "
                    "'attempt_number', 1), :key, 'queued', true, 0, 3, '', '', "
                    "now() - interval '30 days')"
                ),
                {
                    "id": job_id,
                    "workspace": self.workspace,
                    "request_id": f"req_{suffix}",
                    "trace_id": f"trace_{suffix}",
                    "resource_id": f"item_{suffix}",
                    "key": f"localization-heartbeat:{suffix}",
                },
            )

        provider_calls = 0
        contender_job_id: str | None = None

        async def exercise() -> None:
            nonlocal provider_calls, contender_job_id
            with runtime_database(self.worker), patch.object(
                config, "JOB_LEASE_SECONDS", 1
            ):
                claimed = jobs.claim_next(worker_a, lease_seconds=1)
                self.assertIsNotNone(claimed)
                assert claimed is not None
                self.assertEqual(claimed.id, job_id)
                runtime = WorkerRuntime(
                    owner=worker_a, localization_coordinator=object()
                )

                async def slow_provider(_claimed) -> None:
                    nonlocal provider_calls
                    provider_calls += 1
                    await asyncio.sleep(1.6)

                with patch.object(
                    runtime, "_dispatch_localization_job", side_effect=slow_provider
                ):
                    running = asyncio.create_task(runtime._localization_job(claimed))
                    await asyncio.sleep(1.2)
                    contender = jobs.claim_next(worker_b, lease_seconds=1)
                    contender_job_id = contender.id if contender is not None else None
                    await running

        asyncio.run(exercise())

        self.assertEqual(provider_calls, 1)
        self.assertNotEqual(contender_job_id, job_id)
        with self.owner.connect() as connection:
            state, attempt, lease_owner, lease_expires_at = connection.execute(
                self.text(
                    "SELECT state, attempt, lease_owner, lease_expires_at "
                    "FROM jobs WHERE id = :id"
                ),
                {"id": job_id},
            ).one()
        self.assertEqual((state, attempt), ("succeeded", 1))
        self.assertIsNone(lease_owner)
        self.assertIsNone(lease_expires_at)

    def test_scheduled_work_has_a_system_initiator_without_fabricating_a_human_role(
        self,
    ) -> None:
        from unittest.mock import patch

        from app.platform import jobs

        suffix = uuid.uuid4().hex[:10]
        account_id = f"mact_schedule_{suffix}"
        schedule_id = f"msched_{suffix}"
        with self.owner.begin() as connection:
            connection.execute(
                self.text(
                    "INSERT INTO meta_accounts (id, workspace_id, ad_account_id, name, "
                    "currency, timezone_name, api_version, created_at, updated_at) "
                    "VALUES (:id, :workspace, :account, '', 'USD', 'UTC', 'v23.0', "
                    "now(), now())"
                ),
                {
                    "id": account_id,
                    "workspace": self.workspace,
                    "account": f"act_{suffix}",
                },
            )
            connection.execute(
                self.text(
                    "INSERT INTO meta_sync_schedules (id, workspace_id, account_id, "
                    "enabled, timezone_name, local_hour, lookback_days, next_run_at, "
                    "created_at, updated_at) VALUES (:id, :workspace, :account, true, "
                    "'UTC', 3, 3, now() - interval '1 minute', now(), now())"
                ),
                {
                    "id": schedule_id,
                    "workspace": self.workspace,
                    "account": account_id,
                },
            )

        with patch.object(jobs, "engine", self.worker):
            claimed = jobs.claim_next(f"schedule-worker-{suffix}", lease_seconds=60)

        self.assertIsNotNone(claimed)
        self.assertEqual(claimed.context.role, "system")
        self.assertIsNone(claimed.context.initiator_id)
        self.assertEqual(claimed.context.audit_initiator_role, "system")

    def test_worker_dispatch_permissions_are_explicit(self) -> None:
        with self.api.connect() as connection:
            self.assertTrue(
                connection.scalar(
                    self.text(
                        "SELECT has_table_privilege(current_user, "
                        "'public.audit_events', 'INSERT')"
                    )
                )
            )
        with self.worker.connect() as connection:
            for table, privilege in (
                ("meta_sync_schedules", "SELECT"),
                ("meta_sync_schedules", "UPDATE"),
                ("meta_sync_runs", "INSERT"),
                ("meta_ingestions", "INSERT"),
                ("jobs", "INSERT"),
            ):
                allowed = connection.scalar(
                    self.text(
                        "SELECT has_table_privilege(current_user, :table, :privilege)"
                    ),
                    {"table": f"public.{table}", "privilege": privilege},
                )
                self.assertTrue(allowed, f"Worker lacks {privilege} on {table}")
            self.assertTrue(
                connection.scalar(
                    self.text(
                        "SELECT has_table_privilege(current_user, "
                        "'public.audit_events', 'INSERT')"
                    )
                )
            )

    def test_api_privileges_match_the_request_statement_inventory(self) -> None:
        with self.api.connect() as connection:
            # Operational history stays read-only-role territory, with one
            # exception: the API serves the Workspace audit trail itself
            # (``GET /api/v1/audit``, spec §8.8), so it reads ``audit_events``
            # under tenant RLS and still cannot rewrite it (append-only
            # trigger; no UPDATE/DELETE grant).
            for table in (
                "import_batches",
                "launch_audit_log",
                "experiment_state_events",
            ):
                with self.subTest(table=table, privilege="SELECT"):
                    self.assertFalse(
                        connection.scalar(
                            self.text(
                                "SELECT has_table_privilege(current_user, :table, 'SELECT')"
                            ),
                            {"table": f"public.{table}"},
                        )
                    )
            with self.subTest(table="audit_events", privilege="SELECT"):
                self.assertTrue(
                    connection.scalar(
                        self.text(
                            "SELECT has_table_privilege(current_user, "
                            "'public.audit_events', 'SELECT')"
                        )
                    )
                )

            for table in (
                "assets",
                "cost_ledger",
                "meta_accounts",
                "meta_sync_runs",
                "meta_ingestions",
                "launch_previews",
                "launch_operations",
            ):
                with self.subTest(table=table, privilege="UPDATE"):
                    self.assertFalse(
                        connection.scalar(
                            self.text(
                                "SELECT has_table_privilege(current_user, :table, 'UPDATE')"
                            ),
                            {"table": f"public.{table}"},
                        )
                    )

            for table, privilege in (
                ("products", "UPDATE"),
                ("generation_runs", "UPDATE"),
                ("jobs", "UPDATE"),
                ("meta_sync_schedules", "UPDATE"),
                ("experiments", "UPDATE"),
                ("launch_confirmations", "UPDATE"),
            ):
                with self.subTest(table=table, privilege=privilege):
                    self.assertTrue(
                        connection.scalar(
                            self.text(
                                "SELECT has_table_privilege(current_user, :table, :privilege)"
                            ),
                            {"table": f"public.{table}", "privilege": privilege},
                        )
                    )

    def test_audit_events_are_append_only_for_runtime_roles(self) -> None:
        from sqlalchemy.exc import DBAPIError, ProgrammingError

        audit_id = f"audit_{uuid.uuid4().hex}"
        with self.api.begin() as connection:
            self._scope(connection, self.workspace, 17)
            connection.execute(
                self.text(
                    "INSERT INTO audit_events "
                    "(id, workspace_id, initiator_id, initiator_role, executor, "
                    "request_id, trace_id, authorization_epoch, event_type, "
                    "resource_type, resource_id, details_json, created_at) VALUES "
                    "(:id, :workspace, 'user_audit', 'member', 'user', 'req_audit', "
                    "'trace_audit', 17, 'audit.probe', 'probe', 'probe_1', '{}', now())"
                ),
                {"id": audit_id, "workspace": self.workspace},
            )
            for statement in (
                "UPDATE audit_events SET event_type = 'rewritten' WHERE id = :id",
                "DELETE FROM audit_events WHERE id = :id",
            ):
                with self.assertRaises(ProgrammingError):
                    with connection.begin_nested():
                        connection.execute(self.text(statement), {"id": audit_id})

        with self.owner.begin() as connection:
            self.assertEqual(
                connection.scalar(
                    self.text("SELECT count(*) FROM audit_events WHERE id = :id"),
                    {"id": audit_id},
                ),
                1,
            )
            for statement in (
                "UPDATE audit_events SET event_type = 'owner-rewrite' WHERE id = :id",
                "DELETE FROM audit_events WHERE id = :id",
            ):
                with self.assertRaises(DBAPIError):
                    with connection.begin_nested():
                        connection.execute(self.text(statement), {"id": audit_id})

    def test_import_idempotency_is_scoped_to_one_workspace(self) -> None:
        """The same source tree may be imported independently by two tenants."""
        from sqlalchemy.exc import IntegrityError

        other_workspace = f"ws_import_{uuid.uuid4().hex[:8]}"
        source_hash = uuid.uuid4().hex
        with self.owner.begin() as connection:
            connection.execute(
                self.text(
                    "INSERT INTO workspaces "
                    "(id, name, default_currency, authorization_epoch, lifecycle, budget_currency, created_at) "
                    "VALUES (:id, :id, 'USD', 0, 'active', 'USD', now())"
                ),
                {"id": other_workspace},
            )
            for workspace, suffix in (
                (self.workspace, "first"),
                (other_workspace, "second"),
            ):
                connection.execute(
                    self.text(
                        "INSERT INTO import_batches "
                        "(id, workspace_id, source_root, source_hash, status, "
                        "report_json, created_at) VALUES "
                        "(:id, :workspace, '/same/source', :source_hash, "
                        "'completed', CAST('{}' AS json), now())"
                    ),
                    {
                        "id": f"imp_{suffix}_{source_hash}",
                        "workspace": workspace,
                        "source_hash": source_hash,
                    },
                )

            with self.assertRaises(IntegrityError):
                with connection.begin_nested():
                    connection.execute(
                        self.text(
                            "INSERT INTO import_batches "
                            "(id, workspace_id, source_root, source_hash, status, "
                            "report_json, created_at) VALUES "
                            "(:id, :workspace, '/same/source', :source_hash, "
                            "'completed', CAST('{}' AS json), now())"
                        ),
                        {
                            "id": f"imp_duplicate_{source_hash}",
                            "workspace": self.workspace,
                            "source_hash": source_hash,
                        },
                    )

            connection.execute(
                self.text("DELETE FROM import_batches WHERE source_hash = :source_hash"),
                {"source_hash": source_hash},
            )
            connection.execute(
                self.text("DELETE FROM workspaces WHERE id = :workspace"),
                {"workspace": other_workspace},
            )

    def test_runtime_roles_are_not_interchangeable(self) -> None:
        with self.api.connect() as connection:
            self.assertEqual(connection.scalar(self.text("SELECT current_user")), "marketai_domain_api")
        with self.worker.connect() as connection:
            self.assertEqual(
                connection.scalar(self.text("SELECT current_user")),
                "marketai_domain_worker",
            )

        from sqlalchemy.exc import ProgrammingError

        # The Worker creates a product draft when it admits an ads-first first batch's next step (#193),
        # so the API-only write it is refused is the Workspace's spend limit: it may read and lock the
        # row the reservation book checks, never create one or change a limit.
        with self.worker.begin() as connection:
            self._scope(connection, self.workspace, 17)
            for statement in (
                "INSERT INTO spend_guardrails (workspace_id, budget_currency) VALUES (:workspace, 'USD')",
                "UPDATE spend_guardrails SET per_operation_limit = 1000 WHERE workspace_id = :workspace",
                "INSERT INTO credential_versions (id, workspace_id) VALUES ('forbidden', :workspace)",
            ):
                with self.subTest(statement=statement):
                    with self.assertRaises(ProgrammingError):
                        with connection.begin_nested():
                            connection.execute(self.text(statement), {"workspace": self.workspace})

        # A first batch also admits the checks of the images it made (maintainer decision on #197): the
        # Worker may insert a check call, and still never delete one; the API admits every other check.
        with self.worker.connect() as connection:
            privileges = {
                privilege: connection.scalar(
                    self.text("SELECT has_table_privilege(current_user, 'public.marketing_ai_qc_calls', :privilege)"),
                    {"privilege": privilege},
                )
                for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE")
            }
        self.assertEqual(privileges, {"SELECT": True, "INSERT": True, "UPDATE": True, "DELETE": False})

        # A first batch picks the product photos of its images and leaves out the ones the user rejected, and
        # a run item refuses a photo rejected since its preview (#199): the Worker reads the ads-first
        # verification records, and records no verification or download itself.
        with self.worker.connect() as connection:
            privileges = {
                privilege: connection.scalar(
                    self.text("SELECT has_table_privilege(current_user, 'public.marketing_ideas_export_records', :privilege)"),
                    {"privilege": privilege},
                )
                for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE")
            }
        self.assertEqual(privileges, {"SELECT": True, "INSERT": False, "UPDATE": False, "DELETE": False})

    def _seed_check_order_parents(self, workspace: str) -> tuple[str, str]:
        """A project and the run that made an image in ``workspace``, written as the owner and removed again
        with every check order they carry (the shared database is downgraded past this table later)."""
        tag = uuid.uuid4().hex[:8]
        project, run, plan, product = f"mp_{tag}", f"gr_{tag}", f"plan_{tag}", f"prod_{tag}"
        with self.owner.begin() as connection:
            for statement, parameters in (
                ("INSERT INTO products (id, workspace_id, name, description, selling_points, audience, brand_notes,"
                 " ref_images, economics, revision, created_at, updated_at) VALUES (:id, :ws, 'Acme Charge', '', '[]',"
                 " '', '', '[]', '{}', 1, now(), now())", {"id": product}),
                ("INSERT INTO plans (id, workspace_id, product_id, mode, cap, total_full, snapshot_hash, created_at)"
                 " VALUES (:id, :ws, :product, 'full', 0, 1, :hash, now())",
                 {"id": plan, "product": product, "hash": "a" * 64}),
                ("INSERT INTO generation_runs (id, workspace_id, product_id, plan_id, provider, model, aspect_ratio,"
                 " image_size, variants, use_ref, status, total, done, failed, est_cost, currency, revision,"
                 " created_at, updated_at) VALUES (:id, :ws, :product, :plan, 'mock', 'mock', '1:1', '1K', 1, false,"
                 " 'queued', 1, 0, 0, 0, 'USD', 1, now(), now())", {"id": run, "product": product, "plan": plan}),
                ("INSERT INTO marketing_projects (id, workspace_id, revision, state, source_text, flow, created_at,"
                 " updated_at) VALUES (:id, :ws, 1, 'ideas_ready', 'Acme Charge Home', 'ads_first', now(), now())",
                 {"id": project}),
            ):
                connection.execute(self.text(statement), {"ws": workspace, **parameters})

        def remove() -> None:
            with self.owner.begin() as connection:
                for table, column, value in (
                    ("marketing_image_check_orders", "project_id", project),
                    ("generation_runs", "id", run), ("plans", "id", plan),
                    ("marketing_projects", "id", project), ("products", "id", product),
                ):
                    connection.execute(self.text(f"DELETE FROM {table} WHERE {column} = :value"), {"value": value})

        self.addCleanup(remove)
        return project, run

    _CHECK_ORDER_INSERT = (
        "INSERT INTO marketing_image_check_orders (id, workspace_id, project_id, generation_run_id, execution_mode,"
        " quantity, provider, model, unit_maximum, maximum_cost, quote_hash, actor_id, created_at)"
        " VALUES (:id, :ws, :project, :run, 'byok', 1, 'openai', 'gpt-5.5-mini', '0.10', '0.10', :hash, 'u1', now())")

    def test_worker_cannot_order_an_image_check(self) -> None:
        """#381: a check order is what the user agreed to pay, so the API alone writes it; the Worker reads it
        when the image is made, and nobody changes or deletes one."""
        from sqlalchemy.exc import ProgrammingError

        project, run = self._seed_check_order_parents(self.workspace)
        parameters = {"id": f"mico_{uuid.uuid4().hex[:8]}", "ws": self.workspace, "project": project, "run": run,
                      "hash": "q" * 64}
        with self.worker.begin() as connection:
            self._scope(connection, self.workspace, 17)
            with self.assertRaises(ProgrammingError):
                with connection.begin_nested():
                    connection.execute(self.text(self._CHECK_ORDER_INSERT), parameters)
        with self.api.begin() as connection:
            self._scope(connection, self.workspace, 17)
            connection.execute(self.text(self._CHECK_ORDER_INSERT), parameters)

        with self.worker.begin() as connection:
            self._scope(connection, self.workspace, 17)
            self.assertEqual(connection.scalar(self.text(
                "SELECT count(*) FROM marketing_image_check_orders WHERE generation_run_id = :run"), {"run": run}), 1)
        for role in (self.api, self.worker):
            with role.begin() as connection:
                self._scope(connection, self.workspace, 17)
                for statement in ("UPDATE marketing_image_check_orders SET quantity = 2 WHERE id = :id",
                                  "DELETE FROM marketing_image_check_orders WHERE id = :id"):
                    with self.subTest(role=connection.scalar(self.text("SELECT current_user")), statement=statement):
                        with self.assertRaises(ProgrammingError):
                            with connection.begin_nested():
                                connection.execute(self.text(statement), parameters)

    def test_check_orders_stay_in_their_workspace(self) -> None:
        """#381: another Workspace reads none of an order and cannot place one next to this Workspace's run."""
        from sqlalchemy.exc import IntegrityError, ProgrammingError

        other = f"ws_orders_{uuid.uuid4().hex[:8]}"
        with self.owner.begin() as connection:
            connection.execute(self.text(
                "INSERT INTO workspaces (id, name, default_currency, authorization_epoch, lifecycle, budget_currency,"
                " created_at) VALUES (:id, :id, 'USD', 17, 'active', 'USD', now())"), {"id": other})

        def remove_workspace() -> None:
            with self.owner.begin() as connection:
                connection.execute(self.text("DELETE FROM workspaces WHERE id = :id"), {"id": other})

        self.addCleanup(remove_workspace)
        project, run = self._seed_check_order_parents(self.workspace)
        parameters = {"id": f"mico_{uuid.uuid4().hex[:8]}", "ws": self.workspace, "project": project, "run": run,
                      "hash": "q" * 64}
        with self.api.begin() as connection:
            self._scope(connection, self.workspace, 17)
            connection.execute(self.text(self._CHECK_ORDER_INSERT), parameters)

        with self.api.begin() as connection:
            self._scope(connection, other, 17)
            self.assertEqual(connection.scalar(self.text("SELECT count(*) FROM marketing_image_check_orders")), 0)
            with self.assertRaises(ProgrammingError):  # a row of this Workspace written from the other one
                with connection.begin_nested():
                    connection.execute(self.text(self._CHECK_ORDER_INSERT),
                                       {**parameters, "id": f"mico_{uuid.uuid4().hex[:8]}"})
            with self.assertRaises(IntegrityError):  # its own row, but the run and project belong to this one
                with connection.begin_nested():
                    connection.execute(self.text(self._CHECK_ORDER_INSERT),
                                       {**parameters, "id": f"mico_{uuid.uuid4().hex[:8]}", "ws": other})

    @contextmanager
    def _as_role(self, engine):
        """The application's own sessions and Jobs, connected as the runtime role of ``engine``."""
        from unittest.mock import patch

        from sqlalchemy.orm import sessionmaker

        from app.adapters.persistence import database
        from app.platform import jobs

        sessions = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False, future=True)
        with patch.object(database, "engine", engine), patch.object(database, "SessionLocal", sessions), \
                patch.object(jobs, "engine", engine):
            yield

    def _remove_workspace(self, workspace: str) -> None:
        """Every row of ``workspace``, children first: the shared database is downgraded past some of these tables
        later, and those migrations refuse while a row exists. Append-only rows go with their triggers off."""
        from app.adapters.persistence.models import Base

        with self.owner.begin() as connection:
            for table in reversed(Base.metadata.sorted_tables):
                if "workspace_id" not in table.c or not connection.scalar(self.text(
                        f"SELECT EXISTS (SELECT 1 FROM {table.name} WHERE workspace_id = :ws)"), {"ws": workspace}):
                    continue
                connection.execute(self.text(f"ALTER TABLE {table.name} DISABLE TRIGGER USER"))
                connection.execute(self.text(f"DELETE FROM {table.name} WHERE workspace_id = :ws"), {"ws": workspace})
                connection.execute(self.text(f"ALTER TABLE {table.name} ENABLE TRIGGER USER"))
            connection.execute(self.text("DELETE FROM workspaces WHERE id = :ws"), {"ws": workspace})

    def _seed_made_image(self, *, paid: bool = False):
        """Ads-first ideas in a Workspace of their own with one image just made, written as the owner and removed
        again: ``(context of a member, project, run, image)``. ``paid``: made on the Workspace's own OpenAI key,
        with the entitlement and the spend limits a paid call needs; else the Controlled Mock example."""
        from datetime import timedelta
        from decimal import Decimal

        from sqlalchemy.orm import Session

        from app.adapters.persistence.models import (AssetRecord, AssetVersionRecord, GenerationRunRecord, PlanRecord,
                                                     ProductRecord, WorkspaceRecord, utcnow)
        from app.entitlements.cost_models import SpendGuardrailRecord
        from app.entitlements.credentials import CredentialBindingRecord, CredentialVersionRecord
        from app.entitlements.models import EntitlementProjectionRecord
        from app.generation.models import (GenerationRecipeSnapshotRecord, RunItemAssetVersionBindingRecord,
                                           RunItemRecord)
        from app.marketing import ideas
        from app.marketing.models import MarketingProjectRecord
        from app.marketing.planner import example_result
        from app.platform.tenancy import TenantContext

        tag, now, mode = uuid.uuid4().hex[:8], utcnow(), "byok" if paid else "mock"
        workspace, project, run, image = f"ws_auto_check_{tag}", f"mp_{tag}", f"gr_{tag}", f"av_{tag}"
        source = "Acme Charge Home\nCharging can be scheduled from the Acme Charge app."
        understanding = example_result("understanding", {"source_text": source})
        row = MarketingProjectRecord(
            id=project, workspace_id=workspace, product_id=f"prod_{tag}", revision=1, state="ideas_ready",
            source_text=source, flow="ads_first", market="United States", ad_language="en-US",
            understanding_json=understanding, ideas_json=example_result("ideas", {
                "understanding": understanding, "market": "United States", "ad_language": "en-US",
                "strategy_language": "en-US"}))
        made = {"provider": "openai" if paid else "mock", "model": "fixture-image"}
        intent = ideas.ideas_intent(row, row.ideas_json["combinations"][0]["id"])
        money = [
            CredentialVersionRecord(id=f"cv_{tag}", workspace_id=workspace, credential_key="images", version_no=1,
                                    provider="openai", state="active", encrypted_secret=b"fixture",
                                    encrypted_data_key=b"fixture", encryption_key_id="fixture", nonce=b"fixture",
                                    created_by="owner", created_at=now),
            EntitlementProjectionRecord(workspace_id=workspace, entitlement_version=1, lease_sequence=1,
                                        semantic_hash="fixture", issued_at=now, valid_until=now + timedelta(days=1),
                                        resolved_entitlements_json={"controlled_mock": True,
                                                                    "storage.bytes.max": 10 ** 10}),
            SpendGuardrailRecord(workspace_id=workspace, budget_currency="USD", per_operation_limit=Decimal("1"),
                                 rolling_24h_limit=Decimal("5"), period_limit=Decimal("5"),
                                 outstanding_exposure_limit=Decimal("5"), created_at=now, updated_at=now,
                                 updated_by="owner")]
        binding = [CredentialBindingRecord(id=f"cb_{tag}", workspace_id=workspace, binding_scope="generation",
                                           provider="openai", credential_version_id=f"cv_{tag}", bound_by="owner",
                                           created_at=now, updated_at=now)]
        self.addCleanup(self._remove_workspace, workspace)
        with Session(self.owner) as session, session.begin():
            for rows in (
                [WorkspaceRecord(id=workspace, name=workspace, default_currency="USD", budget_currency="USD",
                                 authorization_epoch=17, lifecycle="active", created_at=now)],
                [ProductRecord(id=f"prod_{tag}", workspace_id=workspace, name="Acme Charge Home")],
                *([money, binding] if paid else []),
                [PlanRecord(id=f"plan_{tag}", workspace_id=workspace, product_id=f"prod_{tag}", mode="full", cap=0,
                            total_full=1, snapshot_hash="a" * 64), row,
                 GenerationRecipeSnapshotRecord(id=f"rs_{tag}", workspace_id=workspace, canonicalization_version="v1",
                                                recipe_hash=tag * 8, execution_mode=mode, created_at=now,
                                                canonical_json={"selection": {"marketing_intent": intent}})],
                [GenerationRunRecord(id=run, workspace_id=workspace, product_id=f"prod_{tag}", plan_id=f"plan_{tag}",
                                     **made, aspect_ratio="4:5", image_size="1K", variants=1, use_ref=False,
                                     status="succeeded", total=1, done=1, failed=0, currency="USD", revision=1,
                                     recipe_snapshot_id=f"rs_{tag}", execution_mode=mode)],
                [RunItemRecord(id=f"ri_{tag}", workspace_id=workspace, generation_run_id=run, ordinal=0,
                               combination_fingerprint="fp", semantic_fingerprint="sf", execution_mode=mode,
                               state="succeeded", revision=1, created_at=now, updated_at=now),
                 AssetRecord(id=f"asset_{tag}", workspace_id=workspace, product_id=f"prod_{tag}", run_id=run, **made,
                             combo_id="fp", combo_code="fp", tags_json={}, filename="ad.png", prompt="Acme Charge ad",
                             fingerprint=tag * 8, status="succeeded")],
                [AssetVersionRecord(id=image, workspace_id=workspace, asset_id=f"asset_{tag}", kind="image",
                                    aspect_ratio="4:5", object_key=f"ads/{tag}.png",
                                    committed_object_key=f"ads/{tag}.png", committed_storage_version_id="v1",
                                    content_sha256=tag * 8, byte_size=10, mime_type="image/png",
                                    producing_run_item_id=f"ri_{tag}", origin_kind="generation", execution_mode=mode)],
                [RunItemAssetVersionBindingRecord(id=f"bind_{tag}", workspace_id=workspace, run_item_id=f"ri_{tag}",
                                                  asset_version_id=image, kind="produced", created_at=now)],
            ):
                session.add_all(rows)
                session.flush()
        return TenantContext(workspace_id=workspace, role="member", initiator_id="user_runtime",
                             request_id="req_auto_check", trace_id="trace_auto_check",
                             authorization_epoch=17), project, run, image

    def _order_check(self, context, project: str, run: str, *, unit: str = "0") -> str:
        """The check order of a seeded image, written the way the API writes it."""
        from app.adapters.persistence.database import tenant_session
        from app.marketing.models import MarketingImageCheckOrderRecord

        order, paid = f"mico_{uuid.uuid4().hex[:8]}", unit != "0"
        with self._as_role(self.api), tenant_session(context) as session:
            session.add(MarketingImageCheckOrderRecord(
                id=order, workspace_id=context.workspace_id, project_id=project, generation_run_id=run, quantity=1,
                execution_mode="byok" if paid else "mock", provider="openai" if paid else "mock",
                model="vision-test" if paid else "marketing-qc-example-v1", unit_maximum=unit, maximum_cost=unit,
                quote_hash="q" * 64, actor_id="user_runtime"))
        return order

    def _checked_images(self, context, project: str) -> list[str]:
        """The image of every check of these ideas, as often as it was checked."""
        with self.owner.connect() as connection:
            return list(connection.scalars(self.text(
                "SELECT asset_version_id FROM marketing_ai_qc_calls"
                " WHERE workspace_id = :ws AND project_id = :project"),
                {"ws": context.workspace_id, "project": project}))

    def _wait_until_blocking(self, session, unless=lambda: False) -> None:
        """Return once another connection waits for a lock ``session`` holds, or ``unless`` became true."""
        import time

        backend = session.scalar(self.text("SELECT pg_backend_pid()"))
        deadline = time.monotonic() + 30
        with self.owner.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            while time.monotonic() < deadline:
                if unless() or connection.scalar(self.text(
                        "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE :backend = ANY(pg_blocking_pids(pid)))"),
                        {"backend": backend}):
                    return
                time.sleep(0.01)
        self.fail("no other connection came to wait for this one")

    def test_worker_admits_an_ordered_check_under_its_own_role(self) -> None:
        """#381: the API writes what the user agreed to; the Worker, which can write no order, admits the check on
        it and the API sees it on its way. The order of one Workspace is nothing to another."""
        from sqlalchemy import select

        from app.adapters.persistence.database import tenant_session
        from app.adapters.persistence.models import GenerationRunRecord, JobRecord
        from app.marketing import auto_checks, ideas, ideas_checks
        from app.marketing.ai_qc_models import MarketingAIQCRecord
        from app.platform import jobs
        from app.platform.tenancy import TenantContext
        from app.worker_runtime import WorkerRuntime

        context, project, run, image = self._seed_made_image()
        other = TenantContext(workspace_id=self.workspace, role="member", initiator_id="user_runtime",
                              authorization_epoch=17)

        def seen_by_the_page():
            """``(images expected to be checked, why the user cannot start a check, the checks there are)``."""
            with self._as_role(self.api), tenant_session(context) as session:
                row = ideas.get_ideas_project(session, context, project)
                quoted = ideas_checks.quote_and_inputs(session, context, row, "mock")[0]
                calls = session.scalars(select(MarketingAIQCRecord).where(MarketingAIQCRecord.project_id == project))
                return (auto_checks.expected(session, context, project), quoted["unavailable_reason"],
                        [(call.asset_version_id, call.state) for call in calls])

        order = self._order_check(context, project, run)
        self.assertEqual(seen_by_the_page(), (set(), None, []))

        with self._as_role(self.worker):
            with tenant_session(context) as session:
                auto_checks.notify(session, context, session.get(GenerationRunRecord, run))
            auto_checks.run_admit(other, order)
        self.assertEqual(seen_by_the_page(), ({image}, "checks_in_progress", []))

        with self._as_role(self.worker):
            owner = f"auto-check-{uuid.uuid4().hex[:6]}"
            claimed = jobs.claim_next(owner, job_types=(auto_checks.JOB_TYPE,))
            self.assertEqual((claimed.context.workspace_id, claimed.payload),
                             (context.workspace_id, {"order_id": order}))
            WorkerRuntime(owner=owner)._marketing_auto_check(claimed)
            with tenant_session(context) as session:
                self.assertEqual(session.get(JobRecord, claimed.id).state, "succeeded")
            auto_checks.run_admit(context, order)  # run once more: still one check
        self.assertEqual(seen_by_the_page(), (set(), "checks_in_progress", [(image, "queued")]))

    def test_confirming_an_image_while_a_check_is_admitted_does_not_deadlock(self) -> None:
        """#381: both need the project and the spend limits. The admission is held with the project locked until the
        user's confirmation of another image of the same ideas either waits for it or has the spend limits itself."""
        import json
        import threading
        from concurrent.futures import ThreadPoolExecutor
        from unittest.mock import patch

        from app import config
        from app.adapters.persistence.database import tenant_session
        from app.generation.draft import get_draft
        from app.generation.preview import create_preview
        from app.marketing import auto_checks, ideas, ideas_checks

        prices = json.dumps({"openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.30"}}})
        checks = {"MARKETAI_MARKETING_QC_PROVIDER": "openai", "MARKETAI_MARKETING_QC_MODEL": "vision-test",
                  "MARKETAI_MARKETING_QC_MAX_COST_USD": "0.10"}
        for patcher in (patch.object(config, "PASS_IS_CHECK_ENABLED", True), patch.dict(os.environ, checks),
                        patch.object(config, "GENERATION_MAX_COSTS_JSON", prices)):
            patcher.start()
            self.addCleanup(patcher.stop)
        context, project, run, image = self._seed_made_image(paid=True)
        order = self._order_check(context, project, run, unit="0.10")
        project_locked, limits_locked = threading.Event(), threading.Event()
        admit, submit = ideas_checks.admit_for_order, auto_checks.submit_generation

        def held_admission(session, *args):
            project_locked.set()
            self._wait_until_blocking(session, unless=limits_locked.is_set)
            return admit(session, *args)

        def noted_submission(*args, **kwargs):
            submitted = submit(*args, **kwargs)
            limits_locked.set()
            return submitted

        with self._as_role(self.api):
            with tenant_session(context) as session:
                row = ideas.get_ideas_project(session, context, project)
                drafts = ideas.generation_drafts(
                    session, context, row, row.revision, "openai", config.OPENAI_IMAGE_MODEL,
                    {"aspect_ratio": "4:5", "image_size": "1K", "variants": 1})
                draft = get_draft(session, context, drafts[1]["draft_id"])
                preview = create_preview(session, context, draft.id, draft.revision)
                quoted = auto_checks.quote(session, context, row, preview.id)
            self.assertTrue(quoted["check_included"], quoted)
            with ThreadPoolExecutor(1) as pool:
                with tenant_session(context) as session, self._as_role(self.worker), \
                        patch.object(ideas_checks, "admit_for_order", held_admission), \
                        patch.object(auto_checks, "submit_generation", noted_submission):
                    admission = pool.submit(auto_checks.run_admit, context, order)
                    self.assertTrue(project_locked.wait(30))
                    confirmed = auto_checks.start(
                        session, context, ideas.get_ideas_project(session, context, project), draft.revision,
                        preview_id=preview.id, preview_hash=preview.preview_hash, quote_hash=quoted["quote_hash"],
                        idempotency_key=uuid.uuid4().hex)
                    self.assertIsNotNone(auto_checks.order_of(session, context, confirmed.id))
                admission.result(60)
        self.assertEqual(self._checked_images(context, project), [image])

    def test_a_check_started_by_hand_and_an_admission_at_once_make_one_check(self) -> None:
        """#381: the user's start has not committed yet when the admission comes, so only the project's lock tells the
        admission to wait for it: it then finds the image checked and leaves it alone, without an error."""
        from concurrent.futures import ThreadPoolExecutor

        from app.adapters.persistence.database import tenant_session
        from app.marketing import auto_checks, ideas, ideas_checks

        context, project, run, image = self._seed_made_image()
        order = self._order_check(context, project, run)
        with ThreadPoolExecutor(1) as pool:
            with self._as_role(self.api), tenant_session(context) as session:
                row = ideas.get_ideas_project(session, context, project)
                quoted = ideas_checks.quote_and_inputs(session, context, row, "mock")[0]
                ideas_checks.start(session, context, row, "mock", quoted["quote_hash"])
                with self._as_role(self.worker):
                    admission = pool.submit(auto_checks.run_admit, context, order)
                    self._wait_until_blocking(session)
            admission.result(60)
        self.assertEqual(self._checked_images(context, project), [image])
        with self.owner.connect() as connection:
            self.assertEqual(connection.scalar(self.text(
                "SELECT count(*) FROM audit_events WHERE workspace_id = :ws"
                " AND event_type = 'marketing.ideas_auto_check_skipped'"), {"ws": context.workspace_id}), 0)

    def test_process_startup_checks_the_role_it_really_connected_as(self) -> None:
        import subprocess
        import sys

        command = [
            sys.executable,
            "-c",
            "import sys; from app.adapters.persistence.database import "
            "assert_runtime_role; assert_runtime_role(sys.argv[1])",
        ]
        for url, expected in (
            (API_URL, "marketai_domain_api"),
            (WORKER_URL, "marketai_domain_worker"),
        ):
            environment = dict(os.environ)
            environment["MARKETAI_DATABASE_URL"] = url
            accepted = subprocess.run(
                [*command, expected],
                env=environment,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(accepted.returncode, 0, accepted.stderr)

            rejected = subprocess.run(
                [
                    *command,
                    "marketai_domain_worker"
                    if expected == "marketai_domain_api"
                    else "marketai_domain_api",
                ],
                env=environment,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn("database role mismatch", rejected.stderr)

    def test_worker_records_a_provider_acceptance_and_locks_the_waiting_item(self) -> None:
        """#364: as the Worker role, inside its tenant context, a ``provider_accepted`` event is appended
        (migration ``zzzb364a1b2c3`` admits it) and ``deferred_call.still_current`` takes its row lock on
        the waiting ``run_items`` row, so a second run of the same Job waits for the first to finish."""
        from sqlalchemy.exc import OperationalError
        from sqlalchemy.orm import sessionmaker

        from app.adapters.persistence import database
        from app.generation import deferred_call
        from app.generation.provider_attempt import prepare_attempt
        from app.platform.tenancy import TenantContext
        from app.providers.deferred import SubmittedCall

        suffix = uuid.uuid4().hex[:10]
        product, plan, operation = f"p_acc_{suffix}", f"plan_acc_{suffix}", f"op_acc_{suffix}"
        job, run, item = f"job_acc_{suffix}", f"run_acc_{suffix}", f"ri_acc_{suffix}"
        workspace = f"ws_accepted_{suffix}"
        row = {"w": workspace, "product": product, "plan": plan, "operation": operation, "job": job,
               "run": run, "item": item, "key": f"acceptance:{job}", "reservation": f"sr_acc_{suffix}"}
        # A Workspace of its own, every id unique. The Job only anchors the attempt; it is finished so that no
        # later claim in this database picks it up. These seeded rows stay behind like this file's other tests'.
        with self.owner.begin() as connection:
            for statement in (
                "INSERT INTO workspaces (id, name, default_currency, authorization_epoch, lifecycle, budget_currency,"
                " created_at) VALUES (:w, :w, 'USD', 17, 'active', 'USD', now())",
                "INSERT INTO products (id, workspace_id, name, description, selling_points, audience, brand_notes,"
                " ref_images, economics, revision, created_at, updated_at) VALUES (:product, :w, 'Acme Charge',"
                " '', '[]', '', '', '[]', '{}', 1, now(), now())",
                "INSERT INTO plans (id, workspace_id, product_id, mode, cap, total_full, snapshot_hash, created_at)"
                " VALUES (:plan, :w, :product, 'full', 0, 1, 'acc', now())",
                "INSERT INTO operation_records (id, workspace_id, command_type, state, created_at, updated_at)"
                " VALUES (:operation, :w, 'generation.submit', 'running', now(), now())",
                "INSERT INTO jobs (id, workspace_id, initiator_id, initiator_role, request_id, trace_id,"
                " authorization_epoch, type, resource_type, resource_id, operation_id, payload_version, payload_json,"
                " idempotency_key, state, safe_to_retry_after_crash, attempt, max_attempts, error_code, error_detail,"
                " created_at, finished_at) VALUES (:job, :w, 'runtime-test', 'owner', 'req_acc', 'trace_acc', 17,"
                " 'generation.run_item', 'run_item', :item, :operation, 1, '{}', :key, 'succeeded', true, 1, 3,"
                " '', '', now(), now())",
                "INSERT INTO generation_runs (id, workspace_id, product_id, plan_id, provider, model, aspect_ratio,"
                " image_size, variants, use_ref, status, total, done, failed, est_cost, currency, revision,"
                " created_at, updated_at) VALUES (:run, :w, :product, :plan, 'openai', 'fake-1', '4:5', '1K', 1,"
                " false, 'running', 1, 0, 0, 0, 'USD', 1, now(), now())",
                "INSERT INTO run_items (id, workspace_id, generation_run_id, ordinal, combination_identity_json,"
                " combination_fingerprint, semantic_fingerprint, execution_mode, state, revision, created_at,"
                " updated_at) VALUES (:item, :w, :run, 0, '{}', 'fp_acc', 'fp_acc', 'byok', 'running', 3, now(), now())",
                "INSERT INTO spend_reservations (id, workspace_id, operation_id, job_id, run_item_id, semantic_key_hash,"
                " provider, execution_mode, provider_currency, maximum_provider_amount, budget_currency,"
                " maximum_budget_amount, outstanding_budget_amount, entitlement_version, lease_sequence,"
                " guardrail_revision, platform_policy_version, created_at, updated_at) VALUES (:reservation, :w,"
                " :operation, :job, :item, :key, 'openai', 'byok', 'USD', 0.30, 'USD', 0.30, 0.30, 1, 1, 1, 1,"
                " now(), now())",
            ):
                connection.execute(self.text(statement), row)

        context = TenantContext(workspace_id=workspace, role="owner", initiator_id="runtime-test",
                                request_id="req_acc", trace_id="trace_acc",
                                authorization_epoch=17).for_system_execution()
        sessions = sessionmaker(bind=self.worker, expire_on_commit=False, autoflush=False, future=True)
        previous = database.SessionLocal
        database.SessionLocal = sessions
        self.addCleanup(setattr, database, "SessionLocal", previous)
        # One Worker transaction, rolled back at the end. The acceptance event must not stay: events are
        # append-only (a trigger refuses DELETE), this database is shared with suites that downgrade it, and
        # migration ``zzzb364a1b2c3`` refuses to downgrade while a ``provider_accepted`` event exists. The
        # CHECK, the grants and RLS are all applied when the statement runs, so nothing is lost by not committing.
        with database.tenant_session(context) as session:
            self.assertEqual(session.scalar(self.text("SELECT current_user")), "marketai_domain_worker")
            attempt_id = prepare_attempt(
                session, workspace_id=workspace, operation_id=operation, job_id=job,
                spend_reservation_id=row["reservation"], run_item_id=item, step_kind="generation", call_semantic_key_hash=item,
                attempt_no=0, execution_mode="byok", provider="openai", model="fake-1",
                provider_idempotency_key=item, request_fingerprint_hash=item, chargeability="charged").id
            deferred_call.record_acceptance(session, context, attempt_id=attempt_id, submitted=SubmittedCall(
                request_id="req-acc", handle={"status": "/requests/req-acc"}, metadata={}))
            session.flush()
            stored = session.execute(self.text(
                "SELECT event_type, request_id FROM provider_attempt_events WHERE provider_call_attempt_id = :a"
                " ORDER BY sequence"), {"a": attempt_id}).all()
            self.assertEqual([tuple(event) for event in stored], [("provider_accepted", "req-acc")])
            accepted = deferred_call.accepted_call(session, context, item)
            self.assertEqual((accepted.attempt_id, accepted.request_id), (attempt_id, "req-acc"))
            locked = deferred_call.still_current(session, context, item, 3)
            self.assertEqual(locked.id, item)
            # While this run holds the item, another Worker connection cannot lock it.
            with sessions() as other, other.begin():
                database.apply_to_session(other, context)
                with self.assertRaises(OperationalError) as refused:
                    other.execute(self.text("SELECT id FROM run_items WHERE workspace_id = :w AND id = :item"
                                            " FOR UPDATE NOWAIT"), row)
                self.assertEqual(refused.exception.orig.sqlstate, "55P03")   # lock_not_available
            session.rollback()
        with self.owner.connect() as connection:
            left = connection.execute(self.text(
                "SELECT count(*) FROM provider_attempt_events WHERE workspace_id = :w"), row).scalar()
        self.assertEqual(left, 0, "a provider_accepted event left in this database blocks every later downgrade")

    def test_worker_lanes_take_a_platforms_places_one_at_a_time(self) -> None:
        """#366: a platform that takes only so many images at once (``max_in_flight``). As the Worker role, inside
        its tenant context, ``deferred_call.wait_for_slot`` counts this Workspace's running images with that
        platform and holds a lock for the rest of the transaction, so two lanes cannot both take the last place.
        The lock is per Workspace and platform, and it needs no grant the Worker did not already have."""
        from types import SimpleNamespace

        from sqlalchemy.exc import OperationalError
        from sqlalchemy.orm import sessionmaker

        from app.adapters.persistence import database
        from app.generation import deferred_call
        from app.platform.tenancy import TenantContext

        suffix = uuid.uuid4().hex[:10]
        workspace, elsewhere = f"ws_slot_{suffix}", f"ws_slot_other_{suffix}"

        def remove_seeded():
            # Nothing of this test stays in the database the other PostgreSQL suites share.
            with self.owner.begin() as connection:
                for table in ("run_items", "generation_runs", "plans", "products"):
                    connection.execute(self.text(f"DELETE FROM {table} WHERE workspace_id IN (:a, :b)"),
                                       {"a": workspace, "b": elsewhere})
                connection.execute(self.text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
                                   {"a": workspace, "b": elsewhere})

        self.addCleanup(remove_seeded)

        with self.owner.begin() as connection:
            for w, running in ((workspace, 2), (elsewhere, 0)):
                row = {"w": w, "product": f"p_{w}", "plan": f"plan_{w}", "run": f"run_{w}", "other_run": f"run_o_{w}"}
                for statement in (
                    "INSERT INTO workspaces (id, name, default_currency, authorization_epoch, lifecycle,"
                    " budget_currency, created_at) VALUES (:w, :w, 'USD', 17, 'active', 'USD', now())",
                    "INSERT INTO products (id, workspace_id, name, description, selling_points, audience, brand_notes,"
                    " ref_images, economics, revision, created_at, updated_at) VALUES (:product, :w, 'Acme Charge',"
                    " '', '[]', '', '', '[]', '{}', 1, now(), now())",
                    "INSERT INTO plans (id, workspace_id, product_id, mode, cap, total_full, snapshot_hash, created_at)"
                    " VALUES (:plan, :w, :product, 'full', 0, 1, 'slot', now())",
                    "INSERT INTO generation_runs (id, workspace_id, product_id, plan_id, provider, model, aspect_ratio,"
                    " image_size, variants, use_ref, status, total, done, failed, est_cost, currency, revision,"
                    " created_at, updated_at) VALUES (:run, :w, :product, :plan, 'mage', 'mango-v4', '4:5', '1K', 1,"
                    " false, 'running', 3, 0, 0, 0, 'USD', 1, now(), now())",
                    # Another supplier's running image in the same Workspace takes none of Mage's places.
                    "INSERT INTO generation_runs (id, workspace_id, product_id, plan_id, provider, model, aspect_ratio,"
                    " image_size, variants, use_ref, status, total, done, failed, est_cost, currency, revision,"
                    " created_at, updated_at) VALUES (:other_run, :w, :product, :plan, 'openai', 'fake-1', '4:5', '1K',"
                    " 1, false, 'running', 1, 0, 0, 0, 'USD', 1, now(), now())",
                ):
                    connection.execute(self.text(statement), row)
                items = [(f"ri_{w}_{n}", row["run"], n, "running" if n < running else "queued") for n in range(3)]
                items.append((f"ri_{w}_o", row["other_run"], 0, "running"))
                for item, run, ordinal, state in items:
                    connection.execute(self.text(
                        "INSERT INTO run_items (id, workspace_id, generation_run_id, ordinal, combination_identity_json,"
                        " combination_fingerprint, semantic_fingerprint, execution_mode, state, revision, created_at,"
                        " updated_at) VALUES (:item, :w, :run, :ordinal, '{}', :print, :semantic, 'byok', :state, 1,"
                        " now(), now())"), {"item": item, "w": w, "run": run, "ordinal": ordinal, "state": state,
                                            "print": f"fp_{item}", "semantic": f"fp_{item}"})

        def worker(w):
            return TenantContext(workspace_id=w, role="owner", initiator_id="runtime-test", request_id="req_slot",
                                 trace_id="trace_slot", authorization_epoch=17).for_system_execution()

        sessions = sessionmaker(bind=self.worker, expire_on_commit=False, autoflush=False, future=True)
        previous = database.SessionLocal
        database.SessionLocal = sessions
        self.addCleanup(setattr, database, "SessionLocal", previous)
        context, other_context = worker(workspace), worker(elsewhere)
        with database.tenant_session(context) as session:
            self.assertEqual(session.scalar(self.text("SELECT current_user")), "marketai_domain_worker")
            # Two of this Workspace's images are with Mage; the other supplier's image is not counted.
            self.assertEqual(deferred_call.in_flight(session, context, "mage"), 2)
            self.assertEqual(deferred_call.in_flight(session, context, "openai"), 1)
            deferred_call.wait_for_slot(session, context, "mage", SimpleNamespace(max_in_flight=3), lock=True)
            with self.assertRaises(deferred_call.WaitingForSlot) as full:
                deferred_call.wait_for_slot(session, context, "mage", SimpleNamespace(max_in_flight=2), lock=True)
            self.assertEqual(full.exception.code, "waiting_for_platform_slot")
            # While this lane decides, another lane of the same Workspace and platform waits its turn ...
            with sessions() as second, second.begin():
                database.apply_to_session(second, context)
                second.execute(self.text("SET LOCAL lock_timeout = '200ms'"))
                with self.assertRaises(OperationalError) as waiting:
                    deferred_call.wait_for_slot(second, context, "mage", SimpleNamespace(max_in_flight=3), lock=True)
                self.assertEqual(waiting.exception.orig.sqlstate, "55P03")   # lock_not_available
            # ... while another platform's lane, and another Workspace's, do not.
            with sessions() as second, second.begin():
                database.apply_to_session(second, context)
                second.execute(self.text("SET LOCAL lock_timeout = '200ms'"))
                deferred_call.wait_for_slot(second, context, "openai", SimpleNamespace(max_in_flight=3), lock=True)
            with sessions() as second, second.begin():
                database.apply_to_session(second, other_context)
                second.execute(self.text("SET LOCAL lock_timeout = '200ms'"))
                # Its own images only: none of them is running, whatever the first Workspace has with Mage.
                self.assertEqual(deferred_call.in_flight(second, other_context, "mage"), 0)
                deferred_call.wait_for_slot(second, other_context, "mage", SimpleNamespace(max_in_flight=1), lock=True)
            session.rollback()
        # The lock ended with its transaction: the next lane gets its turn.
        with database.tenant_session(context) as session:
            session.execute(self.text("SET LOCAL lock_timeout = '200ms'"))
            deferred_call.wait_for_slot(session, context, "mage", SimpleNamespace(max_in_flight=3), lock=True)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
