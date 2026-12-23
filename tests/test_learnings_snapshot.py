"""Issue #410 -- what is kept of the learnings: attribution and the snapshot.

Importing ad results, the results template and the pages that showed the
learnings went with the legacy test flow. The imported results and the test
plans stay as rows, and ``compute_snapshot`` still reads them (confirming an
external creative's tags calls it, ``tests/test_external_creatives_api``).

The plan, its Mock sample Run and the committed results are the rows the
deleted flow wrote (``tests/support/legacy_test_plans``); attribution and the
computation are real.

* Results of a plan's images land in that plan's round, by direction and
  factor value.
* Identical inputs reuse the snapshot; a later import of the same image, ad
  and date range replaces the earlier one instead of adding to it.
* Mock results never enter the production partition.
* An image no plan Run can place is reported, never guessed.
* Another Workspace reads nothing of this one.
"""
from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select, update

from tests.support.legacy_test_plans import SAMPLE_SIGNATURES, PlanFixtures
from tests.support.queue_hygiene import cancel_workspace_jobs

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AdTestPlanRunRecord, LearningSnapshotRecord, utcnow
from app.generation.models import RunItemAssetVersionBindingRecord
from app.learnings.attribution import ProductAttribution, parse_signature
from app.library.contracts import ROLE_OWNER

TODAY = utcnow().date()
START = (TODAY - timedelta(days=14)).isoformat()
END = (TODAY - timedelta(days=8)).isoformat()


class SnapshotFixtures(PlanFixtures):
    def _generated(self) -> tuple[str, dict, dict[str, str]]:
        """A product, its plan and the sample Run's images: ``{combination signature: asset version id}``."""
        plan = self._ready_plan()
        run = self._run(plan["plan_id"])
        self._drain()
        with tenant_session(self.ctx) as session:
            attribution = ProductAttribution(session, self.ctx, plan["product_id"])
            images = {}
            for info in attribution.assets.values():
                self.assertEqual(info.plan_id, plan["plan_id"])
                signature = "|".join(
                    [f"direction={info.direction_key}"] + [f"{key}={info.cells[key]}" for key in sorted(info.cells)]
                )
                images[signature] = info.asset_version_id
            bound = session.scalars(
                select(RunItemAssetVersionBindingRecord.asset_version_id).where(
                    RunItemAssetVersionBindingRecord.workspace_id == self.ctx.workspace_id,
                    RunItemAssetVersionBindingRecord.run_item_id.in_([item.id for item in self._items(run["run_id"])]),
                )
            ).all()
        self.assertEqual(set(images), set(SAMPLE_SIGNATURES))
        self.assertEqual(set(images.values()), set(bound))
        return plan["product_id"], plan, images

    def _rows(self, images: dict[str, str], *, impressions: int = 2400, clicks: int = 48) -> list[dict]:
        return [
            {"asset_version_id": version_id, "date_start": START, "date_end": END, "impressions": impressions,
             "clicks": clicks, "spend": "20", "conversions": 1}
            for version_id in images.values()
        ]

    def _snapshots(self, product_id: str) -> list[LearningSnapshotRecord]:
        with tenant_session(self.ctx) as session:
            rows = list(session.scalars(select(LearningSnapshotRecord).where(
                LearningSnapshotRecord.workspace_id == self.ctx.workspace_id,
                LearningSnapshotRecord.product_id == product_id,
            )))
            for row in rows:
                session.expunge(row)
            return rows


class TestSnapshot(SnapshotFixtures):
    def test_results_of_a_plans_images_land_in_its_round_by_direction_and_value(self):
        product_id, plan, images = self._generated()
        self._import_results(product_id, self._rows(images))
        snapshot = self._snapshot(product_id, "mock")
        self.assertEqual(snapshot["evidence_mode"], "mock")
        self.assertEqual(snapshot["observations"], 3)
        self.assertEqual(snapshot["impressions"], 7200)
        self.assertEqual(snapshot["currency"], "USD")
        self.assertEqual(snapshot["unattributable"], [])
        [round_] = snapshot["rounds"]
        self.assertEqual((round_["plan_id"], round_["round_number"], round_["goal"]), (plan["plan_id"], 1, "explore"))
        self.assertEqual(round_["totals"]["impressions"], 7200)
        self.assertEqual([d["direction_key"] for d in round_["directions"]], ["dir-1", "dir-2", "dir-3"])
        self.assertEqual([d["title"] for d in round_["directions"]], [d["title"] for d in plan["directions"]])
        # Each value counts exactly the images whose combination carries it.
        expected: dict[tuple[str, str], int] = {}
        for signature in SAMPLE_SIGNATURES:
            _direction, cells = parse_signature(signature)
            for key, value in cells.items():
                expected[(key, value)] = expected.get((key, value), 0) + 1
        counted = {
            (factor["key"], value["value_id"]): value["n"]["assets"]
            for factor in round_["factors"] for value in factor["values"] if value["n"]["assets"]
        }
        self.assertEqual(counted, expected)
        [audit] = self._audits("learning_snapshot.computed")
        self.assertEqual(audit.resource_id, snapshot["snapshot_id"])
        self.assertEqual(audit.details_json["observations"], 3)

    def test_identical_inputs_reuse_the_snapshot_and_a_later_import_replaces_the_same_range(self):
        product_id, _plan, images = self._generated()
        self._import_results(product_id, self._rows(images))
        first = self._snapshot(product_id, "mock")
        self.assertEqual(self._snapshot(product_id, "mock")["snapshot_id"], first["snapshot_id"])
        self.assertEqual(len(self._snapshots(product_id)), 1)

        # The same images, ads and date range again: the later import counts, not the sum.
        self._import_results(product_id, self._rows(images, impressions=3000, clicks=90))
        second = self._snapshot(product_id, "mock")
        self.assertNotEqual(second["snapshot_id"], first["snapshot_id"])
        self.assertEqual(second["observations"], 3)
        self.assertEqual(second["impressions"], 9000)
        # History is not rewritten: the first snapshot still says what it said.
        stored = {row.id: row.result_json for row in self._snapshots(product_id)}
        self.assertEqual(stored[first["snapshot_id"]]["impressions"], 7200)

    def test_mock_results_never_enter_the_production_partition(self):
        product_id, _plan, images = self._generated()
        self._import_results(product_id, self._rows(images))
        production = self._snapshot(product_id, "production")
        self.assertEqual((production["observations"], production["impressions"]), (0, 0))
        self.assertEqual(production["rounds"], [])
        self.assertEqual(production["unattributable"], [])
        self.assertEqual(self._snapshot(product_id, "mock")["observations"], 3)

    def test_an_image_no_plan_run_can_place_is_reported_not_guessed(self):
        product_id, plan, images = self._generated()
        self._import_results(product_id, self._rows(images))
        # The stage row no longer says which combination each image was.
        with tenant_session(self.ctx) as session:
            session.execute(
                update(AdTestPlanRunRecord)
                .where(AdTestPlanRunRecord.workspace_id == self.ctx.workspace_id,
                       AdTestPlanRunRecord.plan_id == plan["plan_id"])
                .values(selection_json={"fingerprints": {}})
            )
        snapshot = self._snapshot(product_id, "mock")
        self.assertEqual(snapshot["rounds"], [])
        self.assertEqual({row["reason_code"] for row in snapshot["unattributable"]}, {"not_from_test_plan"})
        self.assertEqual(len(snapshot["unattributable"]), 3)
        self.assertEqual(sum(row["impressions"] for row in snapshot["unattributable"]), 7200)

    def test_another_workspace_reads_nothing_of_this_one(self):
        product_id, _plan, images = self._generated()
        self._import_results(product_id, self._rows(images))
        mine = self._snapshot(product_id, "mock")
        other = self._make_context(role=ROLE_OWNER, actor="owner_b")
        self.addCleanup(cancel_workspace_jobs, other.workspace_id)
        self.current = other
        with tenant_session(other) as session:
            attribution = ProductAttribution(session, other, product_id)
            self.assertEqual((attribution.assets, attribution.plans), ({}, {}))
        foreign = self._snapshot(product_id, "mock")
        self.assertNotEqual(foreign["snapshot_id"], mine["snapshot_id"])
        self.assertEqual((foreign["observations"], foreign["rounds"], foreign["unattributable"]), (0, [], []))
        self.current = self.ctx
        self.assertEqual([row.id for row in self._snapshots(product_id)], [mine["snapshot_id"]])


if __name__ == "__main__":
    import unittest

    unittest.main()
