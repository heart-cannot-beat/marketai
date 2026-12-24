"""Issue #410 -- the legacy tests are deleted; what they left behind still shows.

The guided "set the ad test" flow (``/w/{slug}/tests``, ``app/plans``), the
results import and the learnings pages are gone. Code only: their tables and
rows stay.

* The thirteen operations are neither served nor in the contract. A Member,
  an Owner and another Workspace alike get what any address this service
  does not have gets: 404 to a GET and 405 to another method (the catch-all
  static mount only answers GET). The browser's only way in is the BFF,
  whose allowlist is generated from the contract, so there every one of
  them is 404 ``route_not_found``
  (``web/__tests__/domain-client/gateway-operations.spec.ts``).
* The Worker has no ``test_plans.draft`` handler: a Job of that type left in
  the queue fails as ``unknown_job_type`` and leaves its plan untouched.
* The ``results_import`` upload purpose is refused.
* A Run a legacy plan submitted is still listed, with its items and images,
  by the endpoints the Assets page and the Run page read.
"""
from __future__ import annotations

import json
import uuid
from pathlib import Path

from tests.support.legacy_test_plans import PlanFixtures
from tests.support.queue_hygiene import cancel_workspace_jobs

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AdTestPlanRecord, JobRecord
from app.library.contracts import ROLE_OWNER
from app.main import app
from app.platform.job_policy import JOB_POLICIES
from app.platform.purpose_policies import PURPOSE_POLICIES

CONTRACT = Path(__file__).resolve().parent.parent / "contracts" / "openapi" / "marketai-domain-v1.json"

#: operation id -> (method, path) as it was served before #410.
REMOVED = {
    "create_test_plan": ("POST", "/api/v1/test-plans"),
    "list_test_plans": ("GET", "/api/v1/test-plans"),
    "get_test_plan": ("GET", "/api/v1/test-plans/{plan_id}"),
    "revise_test_plan": ("POST", "/api/v1/test-plans/{plan_id}/revise"),
    "create_test_plan_run": ("POST", "/api/v1/test-plans/{plan_id}/runs"),
    "get_test_plan_results": ("GET", "/api/v1/test-plans/{plan_id}/results"),
    "get_generation_defaults": ("GET", "/api/v1/generation/defaults"),
    "update_generation_defaults": ("PUT", "/api/v1/generation/defaults"),
    "create_results_import": ("POST", "/api/v1/results/imports"),
    "get_results_import": ("GET", "/api/v1/results/imports/{import_id}"),
    "commit_results_import": ("POST", "/api/v1/results/imports/{import_id}/commit"),
    "get_product_learnings": ("GET", "/api/v1/products/{product_id}/learnings"),
    "get_results_template": ("GET", "/api/v1/products/{product_id}/results/template"),
}


class TestRemovedOperations(PlanFixtures):
    def test_the_operations_are_neither_served_nor_in_the_contract(self):
        served = {getattr(route, "operation_id", None) for route in app.routes}
        paths = {getattr(route, "path", "") for route in app.routes}
        contract = json.loads(CONTRACT.read_text(encoding="utf-8"))
        in_contract = {
            operation.get("operationId")
            for item in contract["paths"].values() for operation in item.values() if isinstance(operation, dict)
        }
        for operation_id, (_method, path) in REMOVED.items():
            with self.subTest(operation=operation_id):
                self.assertNotIn(operation_id, served)
                self.assertNotIn(path, paths)
                self.assertNotIn(operation_id, in_contract)
                self.assertNotIn(path, contract["paths"])

    def test_every_caller_gets_what_an_unknown_address_gets_and_nothing_is_written(self):
        plan = self._ready_plan()
        other = self._make_context(role=ROLE_OWNER, actor="owner_b")
        self.addCleanup(cancel_workspace_jobs, other.workspace_id)
        ids = {"plan_id": plan["plan_id"], "import_id": "rimp_anything", "product_id": plan["product_id"]}
        # What this service answers for an address it never had.
        unknown = {
            method: self.client.request(method, "/api/v1/no-such-thing", headers=self._headers()).status_code
            for method in ("GET", "POST", "PUT")
        }
        self.assertEqual(unknown, {"GET": 404, "POST": 405, "PUT": 405})
        for caller, ctx in (("member", self.ctx), ("owner", self.owner_ctx(self.ctx)), ("other workspace", other)):
            self.current = ctx
            for operation_id, (method, path) in REMOVED.items():
                with self.subTest(caller=caller, operation=operation_id):
                    response = self.client.request(
                        method, path.format(**ids), headers=self._headers(),
                        json=None if method == "GET" else {"product_id": plan["product_id"]},
                    )
                    self.assertEqual(response.status_code, unknown[method], response.text)
                    self.assertIn(response.json()["detail"], ("Not Found", "Method Not Allowed"))
        self.current = self.ctx
        with tenant_session(self.ctx) as session:
            record = session.get(AdTestPlanRecord, plan["plan_id"])
            self.assertEqual((record.status, record.revision), ("ready", 1))
            jobs = session.query(JobRecord).filter(JobRecord.workspace_id == self.ctx.workspace_id).count()
        self.assertEqual(jobs, 0, "no drafting Job was queued")
        for event in ("test_plan.created", "test_plan.revised", "result_import.previewed", "result_import.committed"):
            self.assertEqual(self._audits(event), [], event)

    def test_a_leftover_drafting_job_fails_as_an_unknown_type(self):
        self.assertNotIn("test_plans.draft", JOB_POLICIES)
        plan = self._ready_plan()
        job_id = f"job_{uuid.uuid4().hex}"
        with tenant_session(self.ctx) as session:
            session.add(JobRecord(
                id=job_id, workspace_id=self.ctx.workspace_id,
                initiator_id=self.ctx.initiator_id, initiator_role=self.ctx.audit_initiator_role,
                type="test_plans.draft", payload_json={"plan_id": plan["plan_id"]},
                idempotency_key=f"ci-only-leftover-{uuid.uuid4().hex}", state="queued",
            ))
        self._drain()
        with tenant_session(self.ctx) as session:
            job = session.get(JobRecord, job_id)
            self.assertEqual((job.state, job.error_code), ("failed", "unknown_job_type"))
            record = session.get(AdTestPlanRecord, plan["plan_id"])
            self.assertEqual((record.status, record.revision), ("ready", 1))

    def test_the_results_import_upload_purpose_is_refused(self):
        self.assertNotIn("results_import", PURPOSE_POLICIES)
        response = self.client.post("/api/v1/upload-intents", headers=self._headers(), json={
            "purpose": "results_import", "owner_kind": "product", "owner_id": None, "filename": "results.csv",
            "content_type": "text/csv", "content_length_min": 10, "content_length_max": 1000,
            "checksum_sha256_b64": "deadbeef==",
        })
        self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(response.json()["code"], "unknown_purpose")


class TestLegacyRunsStillShow(PlanFixtures):
    def test_a_legacy_plans_run_is_still_listed_with_its_items_and_images(self):
        plan = self._ready_plan()
        run = self._run(plan["plan_id"])
        self._drain()
        run_id = run["run_id"]

        listed = self.client.get("/api/v1/generation/runs", params={"product_id": plan["product_id"]})
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertIn(run_id, [item["id"] for item in listed.json()["items"]])

        detail = self.client.get(f"/api/v1/generation/runs/{run_id}")
        self.assertEqual(detail.status_code, 200, detail.text)

        items = self.client.get(f"/api/v1/generation/runs/{run_id}/items")
        self.assertEqual(items.status_code, 200, items.text)
        self.assertEqual(len(items.json()["items"]), 3)
        self.assertEqual({item["state"] for item in items.json()["items"]}, {"succeeded"})

        assets = self.client.get("/api/v1/generation/assets", params={"run_id": run_id})
        self.assertEqual(assets.status_code, 200, assets.text)
        self.assertEqual(len(assets.json()["items"]), 3)

        # Another Workspace sees none of it.
        other = self._make_context(role=ROLE_OWNER, actor="owner_b")
        self.addCleanup(cancel_workspace_jobs, other.workspace_id)
        self.current = other
        self.assertEqual(self.client.get(f"/api/v1/generation/runs/{run_id}").status_code, 404)
        foreign = self.client.get("/api/v1/generation/assets", params={"run_id": run_id})
        self.assertEqual(foreign.json().get("items", []), [])


if __name__ == "__main__":
    import unittest

    unittest.main()
