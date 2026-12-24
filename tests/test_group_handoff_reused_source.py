"""A source image a test project handed off, reused as it is, needs no second review (#420, design §5.8).

Localization binds the source image itself to a target market when nothing on it has to change (contract §13.1,
a ``source_reuse`` binding). Such a binding takes its review from the Workspace's shared review chain, and an
image a test project handed off has no row there: it was reviewed in its own round. For that source "no
conclusion on the shared chain" counts as approved; a rejection or a request for changes there still decides,
and a cleared conclusion goes back to approved. Nothing is written to the shared chain; the event that creates
the binding records what it rests on. A changed image and a plan-first source keep the rule they had.

Nothing in the application publishes a ``source_reuse`` binding yet; like ``tests.test_localization_binding_review``
these tests call ``publish_binding`` on a real batch's item. The rounds are those of
``tests.test_marketing_group_handoff``; the batches run with the mock edit provider.
"""
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy import select

from app import config
from app.adapters.persistence import models as m
from app.adapters.persistence.database import tenant_session
from app.generation.review import create_review, find_review_head, project_effective_review
from app.localization.binding import (REVIEW_BASIS_ROUND, REVIEW_EVENT_TYPE, _review_state_for,
                                      assess_binding_eligibility, publish_binding)
from app.platform.runtime_role import WORKER_ROLE, entered_as
from tests.support.offers import publish_offer, publish_product
from tests.test_group_handoff_downstream import DownstreamFixtures, LocalizationBatches
from tests.test_localization_routes import MARKET_COUNTRY
from tests.test_marketing_workflow import MarketingWorkflowFixtures
import tests.test_marketing_evidence_handoff as evidence_tests


class ReusedSource:
    """A batch on a handoff, run to its confirmation, and the binding of its item that reuses the source."""

    def item(self, found):
        batch = self.draft(found)
        self.prepare(found, batch)
        confirmed = self.confirm(found, batch)
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        with tenant_session(self.context) as session:
            item = session.scalar(select(m.LocalizationItemRecord).where(
                m.LocalizationItemRecord.workspace_id == self.context.workspace_id,
                m.LocalizationItemRecord.batch_id == batch["batch_id"]))
            session.expunge(item)
        self.assertEqual((item.source_asset_version_id, item.decision_id), (found.image, found.decision))
        return item

    def reuse(self, item):
        """Publish the binding as Localization's Worker does at the end of an item."""
        with tenant_session(self.context) as session, entered_as(WORKER_ROLE):
            return publish_binding(session, self.context, item_id=item.id, batch_id=item.batch_id,
                                   publication_id=None, actor_id=self.context.initiator_id)

    def state(self, binding_id) -> tuple[str, bool]:
        with tenant_session(self.context) as session:
            binding = session.get(m.MarketAssetBindingRecord, binding_id)
            return binding.review_state, binding.ready_for_experiment

    def events(self, binding_id) -> list:
        with tenant_session(self.context) as session:
            return [SimpleNamespace(type=e.event_type, new=dict(e.new_state_json)) for e in session.scalars(
                select(m.MarketAssetBindingEventRecord).where(
                    m.MarketAssetBindingEventRecord.workspace_id == self.context.workspace_id,
                    m.MarketAssetBindingEventRecord.binding_id == binding_id)
                .order_by(m.MarketAssetBindingEventRecord.sequence))]

    def eligible(self, binding_id) -> tuple[bool, tuple[str, ...]]:
        with tenant_session(self.context) as session:
            report = assess_binding_eligibility(session, self.context, binding_id=binding_id)
            return report.eligible_for_experiment, report.findings

    def shared(self, image, value) -> str:
        """A review on the Workspace's shared chain, correcting the one before it."""
        with tenant_session(self.context) as session:
            head = find_review_head(session, self.context, image)
            return create_review(session, self.context, image, value, "Fixture: a review on the shared chain.",
                                 self.context.initiator_id, supersedes_review_id=head.id if head else None).id

    def rule(self, item, kind, context=None):
        context = context or self.context
        with tenant_session(context) as session:
            return _review_state_for(
                session, context, binding_kind=kind, batch_id=item.batch_id, item_id=item.id,
                effective=project_effective_review(session, context, item.source_asset_version_id))


class TestProjectSourceTests(ReusedSource, DownstreamFixtures):
    def test_it_is_approved_from_the_start_and_ready_for_an_experiment(self):
        found = self.handed_off()
        self.assertEqual(self.shared_reviews(found.image), 0)
        item = self.item(found)
        bound = self.reuse(item)
        self.assertEqual((bound.binding_kind, bound.bound_asset_version_id), ("source_reuse", found.image))
        self.assertEqual((bound.review_state, bound.ready_for_experiment), ("approved", True))
        self.assertEqual(self.state(bound.binding_id), ("approved", True))
        self.assertEqual(self.eligible(bound.binding_id), (True, ()))
        # Nobody reviewed it on the shared chain and nothing was written there: the event that created the
        # binding says what its review rests on -- the handoff of this image, from this round.
        self.assertEqual(self.shared_reviews(found.image), 0)
        [published] = self.events(bound.binding_id)
        self.assertEqual((published.type, published.new["review_state"], published.new["ready_for_experiment"]),
                         ("published", "approved", True))
        _, version, proof, *_ = self.records(found.decision)
        self.assertEqual(published.new["review_basis"], {
            "kind": REVIEW_BASIS_ROUND, "decision_id": found.decision, "experiment_version_id": version.id,
            "round_id": found.row["id"], "evaluation_id": proof["evaluation_id"]})

    def test_a_later_conclusion_on_the_shared_chain_decides_and_clearing_it_gives_the_approval_back(self):
        found = self.handed_off()
        bound = self.reuse(self.item(found)).binding_id
        for value in ("rejected", "needs_changes"):
            with self.subTest(value=value):
                review = self.shared(found.image, value)
                self.assertEqual(self.state(bound), (value, False))
                moved = self.events(bound)[-1]
                self.assertEqual((moved.type, moved.new["review_state"], moved.new["quality_review_id"]),
                                 (REVIEW_EVENT_TYPE, value, review))
                self.assertNotIn("review_basis", moved.new)
                self.assertFalse(self.eligible(bound)[0])
        # Cleared: there is no conclusion on the shared chain again, so the round's own review counts again.
        cleared = self.shared(found.image, "cleared")
        self.assertEqual(self.state(bound), ("approved", True))
        back = self.events(bound)[-1]
        self.assertEqual((back.type, back.new["review_state"], back.new["quality_review_id"], back.new["review_basis"]["kind"]),
                         (REVIEW_EVENT_TYPE, "approved", cleared, REVIEW_BASIS_ROUND))
        self.assertEqual(self.eligible(bound), (True, ()))
        # An approval there is an approval, as for any image.
        self.shared(found.image, "approved")
        self.assertEqual(self.state(bound), ("approved", True))

    def test_a_change_to_the_round_s_own_review_is_caught_by_the_source_check_not_by_the_binding(self):
        found = self.handed_off(shared=False, orders="5")
        bound = self.reuse(self.item(found)).binding_id
        self.assertEqual(self.eligible(bound), (True, ()))
        self.pass_ads(found.project, "c1_1", decision="rejected")
        with patch.object(config, "PASS_IS_CHECK_ENABLED", True):
            # The binding keeps what it was given; whether it may be used is asked of the source every time.
            self.assertEqual(self.state(bound), ("approved", True))
            eligible, findings = self.eligible(bound)
        self.assertFalse(eligible)
        self.assertIn("marketing_handoff_ad_not_exportable", findings)

    def test_a_changed_image_and_another_workspace_are_not_read_this_way(self):
        found = self.handed_off()
        item = self.item(found)
        self.assertEqual(self.rule(item, "source_reuse")[0], "approved")
        # A localized binding is bound to a new image nobody reviewed: it waits for review as before.
        self.assertEqual(self.rule(item, "localized"), ("pending_review", None))
        # Another Workspace has no such handoff: the same item read as theirs rests on nothing.
        self.assertEqual(self.rule(item, "source_reuse", self._make_context()), ("pending_review", None))


class PlanFirstSourceTests(ReusedSource, LocalizationBatches, MarketingWorkflowFixtures):
    """A source a plan-first round handed off keeps reading the shared chain."""
    confirmed = evidence_tests.TestMarketingEvidenceHandoff.confirmed
    evaluated_real_contract = evidence_tests.TestMarketingEvidenceHandoff.evaluated_real_contract
    handoff = evidence_tests.TestMarketingEvidenceHandoff.handoff

    def test_no_conclusion_on_the_shared_chain_means_waiting_for_review(self):
        row = self.evaluated_real_contract()
        plan = row["snapshot"]["plan"]
        _, product_version = publish_product(self.owner, row["snapshot"]["understanding"]["product_name"])
        offer_entry, offer_version = publish_offer(self.owner, product_version, markets=["US", MARKET_COUNTRY], sku="adapter", **{
            "name": "Confirmed adapter offer", "landing_page_url": plan["landing_page"], "valid_from": "2024-01-01",
            "source_market_snapshot": {"market": "US", "placement": "feed", "country": "US", "locale": "en-US",
                                       "currency": "USD"}})
        response = self.handoff(row, offer_version)
        self.assertEqual(response.status_code, 201, response.text)
        found = SimpleNamespace(image=row["evaluation"]["qualified_asset_version_ids"][0], decision=response.json()["id"],
                                product_version=product_version, offer_entry=offer_entry, offer_version=offer_version)
        bound = self.reuse(self.item(found))
        # It was approved on the shared chain, and the binding reads that: no other basis is recorded.
        self.assertEqual((bound.review_state, bound.ready_for_experiment), ("approved", True))
        self.assertNotIn("review_basis", self.events(bound.binding_id)[0].new)
        self.shared(found.image, "cleared")
        self.assertEqual(self.state(bound.binding_id), ("pending_review", False))
        self.assertNotIn("review_basis", self.events(bound.binding_id)[-1].new)
