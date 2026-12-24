"""What Localization asks of an ad a test project handed off (#419, ADR 0021 items 7 and 8).

A round of a test project hands off the images of a group that passed by orders (#418). Two downstream checks
read such a source by rules of its own; every other source keeps the rules it had:

* review: the round's own review passed the image, and the Workspace's shared review chain holds nothing that
  did not pass it. No record there is not a problem, and none is written;
* product version: the offer points at a version of the test's own product entry in the creative library that
  was not withdrawn -- a superseded one counts, and the product's name is not compared. A TruthPackage resolved
  for such sources reads the product version the same way, so a batch in progress does not stop when the
  product gets a new version.

The ladders are those of ``tests.test_marketing_group_handoff``. Offers, fact sets and policies are published
through the creative library as an Owner, and batches go through the Localization API. No paid call is made and
nothing is sent to Meta.
"""
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy import func, select

from app import config
from app.adapters.persistence import models as m
from app.adapters.persistence.database import tenant_session
from app.generation.review import create_review
from app.library import service
from app.library.contracts import ENTRY_MANUAL_FACT_SET
from app.localization.claims import create_inventory_from_analysis
from app.localization.eligibility import list_eligible_winners, validate_source_for_batch
from app.localization.truth import (PRODUCT_VERSION_EFFECTIVE, PRODUCT_VERSION_NOT_WITHDRAWN, assess_truth_freshness,
                                    product_version_rule_for)
from app.main import app
from app.marketing.models import MarketingProjectRecord
from app.platform.http_identity import request_tenant_context
from app.platform.runtime_role import WORKER_ROLE, entered_as
from tests.support.offers import publish_offer, publish_product, republish_offer
from tests.support.truth_sources import publish_truth_sources
from tests.test_localization_batch import _make_market_policy_version
from tests.test_localization_routes import MARKET_COUNTRY, _next_market_id
from tests.test_marketing_group_handoff import GroupHandoffFixtures
from tests.test_marketing_workflow import MarketingWorkflowFixtures
import tests.test_marketing_evidence_handoff as evidence_tests


class LocalizationBatches:
    """Localization's side, for any handoff of ``self.context``'s Workspace. ``found`` names the handoff: its
    image and decision, the product version and the offer (entry and version) it recorded."""

    def setUp(self):
        super().setUp()
        #: The same Workspace's Owner: only an Owner publishes offers and withdraws versions.
        self.owner = replace(self.context, role="owner")

    def republish_product(self, entry_id, **changes) -> str:
        """The product gets a new version in the creative library; the one before it becomes superseded."""
        with tenant_session(self.context) as session:
            entry = session.get(m.LibraryEntryRecord, entry_id)
            content = dict(session.get(m.LibraryVersionRecord, entry.current_version_id).content_json)
        revision = int(service.get_entry(self.owner, entry_id)["draft"]["revision"])
        draft = service.save_draft(self.owner, entry_id, {**content, **changes}, expected_revision=revision)
        return service.publish(self.owner, entry_id, draft["revision"])["id"]

    def library_version(self, version_id) -> tuple[str, str]:
        with tenant_session(self.context) as session:
            version = session.get(m.LibraryVersionRecord, version_id)
            return version.state, version.eligibility

    def source(self, decision_id, image, context=None) -> tuple[str, ...]:
        """What Localization's source check finds against this handoff: nothing when it may be used."""
        context = context or self.context
        with tenant_session(context) as session:
            report = validate_source_for_batch(session, context, image, decision_id, requested_evidence_tier="production")
            self.assertEqual(report.valid, not report.findings)
            return report.findings

    def offered(self) -> list[str]:
        """The decisions Localization offers as sources, as its page reads them."""
        response = self.client.get("/api/v1/localization/workspace")
        self.assertEqual(response.status_code, 200, response.text)
        return [source["decision_id"] for source in response.json()["eligible_sources"]]

    def draft(self, found, expect=201, product_version_id=None, target=None):
        """A Localization batch on the handoff, to a market the offer sells in: a new one, or ``target``."""
        if target is None:
            with tenant_session(self.context) as session:
                policy = _make_market_policy_version(session, _next_market_id())
                target = {"market_policy_version_id": policy.id, "country": policy.country,
                          "market": session.get(m.MarketPolicyRecord, policy.market_policy_id).market_id}
        response = self.client.post("/api/v1/localization/batches", headers={"Idempotency-Key": m.new_id("ik")}, json={
            "product_version_id": product_version_id or found.product_version, "offer_version_id": found.offer_version,
            "truth_data_mode": "real", "provider_execution_mode": "mock",
            "sources": [{"asset_version_id": found.image, "decision_id": found.decision}],
            "market_targets": [{key: target[key] for key in ("market_policy_version_id", "market")}]})
        self.assertEqual(response.status_code, expect, response.text)
        return {**response.json(), "target": target, "country": target["country"]}

    def truth_sources(self, found, country) -> tuple[str, str]:
        """A policy and a fact set of the offer's price in ``country``: the policy version and the fact set version."""
        tag = m.new_id("t")
        sources = publish_truth_sources(self.owner, tag, data_source_content={"adapter_kind": "manual", "execution_mode": "real"},
                                        fact_rules={"price": "block", "availability": "skip"}, max_staleness_seconds=86400 * 30)
        now = datetime.now(timezone.utc).replace(microsecond=0)
        window = {"valid_from": (now - timedelta(days=1)).isoformat(), "valid_to": (now + timedelta(days=20)).isoformat(),
                  "country_code": country, "evidence_source": "Acme Charge price list", "offer_entry_id": found.offer_entry}
        entry = service.create_entry(self.owner, entry_type=ENTRY_MANUAL_FACT_SET, display_name=f"Facts {tag}", content={
            "data_source_entry_id": sources.data_source_entry_id, "facts": [
                {"fact_id": "price-1", "fact_type": "price", "amount": "19.99", "currency": "USD", **window},
                {"fact_id": "availability-1", "fact_type": "availability", "available": True, **window}]})
        return sources.policy_version_id, service.publish(self.owner, entry["id"], entry["draft"]["revision"])["id"]

    def step(self, batch, name, body, key=None):
        """One command on the batch, at the revision its page shows."""
        path = f"/api/v1/localization/batches/{batch['batch_id']}"
        revision = self.client.get(path).json()["revision"]
        return self.client.post(f"{path}/{name}", json=body,
                                headers={"Idempotency-Key": key or m.new_id("ik"), "If-Match": str(revision)})

    def prepare(self, found, batch, sources=None, expect=200):
        """Start preparing the batch: its TruthPackage is resolved; the image's analysis is already there."""
        recipe = f"recipe-{batch['batch_id']}"
        with tenant_session(self.context) as session:
            create_inventory_from_analysis(
                session, self.context, asset_version_id=found.image, analysis_recipe_hash=recipe,
                claims=[{"claim_type": "headline", "scope_key": f"k1_{batch['batch_id']}", "ocr_text": "Charge at home",
                         "confidence": 0.99, "risk": "low", "conflicting": False}],
                provider="mock-vision", model="mock-vision-1", rule_version="claims-rule-v1",
                analysis_execution_mode="mock", adapter_version="mock-v1", mock_scenario="default", mock_version="v1")
        policy, fact_set = sources or self.truth_sources(found, batch["country"])
        response = self.step(batch, "start-preparation", key=f"{batch['batch_id']}-start", body={
            "truth_resolution_policy_version_id": policy, "manual_fact_set_version_id": fact_set,
            "analysis_recipe_hash": recipe, "analysis_provider": "mock-vision", "analysis_model": "mock-vision-1",
            "analysis_adapter_version": "mock-v1"})
        self.assertEqual(response.status_code, expect, response.text)
        return {**response.json(), "sources": (policy, fact_set)}

    def decide(self, found, batch):
        """The next step of a prepared batch: its claim kept as it is. The answer to those claim decisions."""
        return self.step(batch, "claim-decisions", {
            "asset_version_id": found.image, "target_market": batch["target"]["market"],
            "analysis_recipe_hash": f"recipe-{batch['batch_id']}", "decisions": [{"claim_index": 0, "action": "preserve"}],
            "copy_policy_snapshot": {}, "source_locale": "en-US", "target_locale": "en-US", "requested_evidence_tier": "mock"})

    def assert_stopped_on_stale_package(self, found, batch, product_version_id) -> None:
        """The prepared batch does not go on: its claim decisions are refused, saying its package is stale and
        why (#429), and the batch is left as it was."""
        before = self.batch_page(batch)
        stopped = self.decide(found, batch)
        self.assertEqual((stopped.status_code, stopped.json()["code"], stopped.json()["findings"]), (
            422, "stale_truth_package", [f"library_dependency_not_effective:product_version:{product_version_id}"]),
            stopped.text)
        after = self.batch_page(batch)
        self.assertEqual([after[key] for key in ("revision", "phase", "preparation_stage", "updated_at")],
                         [before[key] for key in ("revision", "phase", "preparation_stage", "updated_at")])
        self.assertNotEqual(after["phase"], "running")

    def confirm(self, found, batch):
        """The rest of the way for a prepared batch: its claim kept, the copy approved, the batch confirmed.
        The answer to the confirmation; both the source check and the package's freshness are asked there."""
        decided = self.decide(found, batch)
        self.assertEqual(decided.status_code, 200, decided.text)
        approved = self.step(batch, "approve-copy", {"copy_version_id": decided.json()["copy_version_id"]})
        self.assertEqual(approved.status_code, 200, approved.text)
        return self.step(batch, "confirm", {"edit_provider": "mock-edit", "edit_model": "mock-edit-1",
                                            "edit_adapter_version": "mock-edit-v1"})

    def fresh(self, truth_package_id, context=None) -> tuple[bool, tuple[str, ...]]:
        context = context or self.context
        with tenant_session(context) as session:
            report = assess_truth_freshness(session, context, truth_package_id, at=datetime.now(timezone.utc))
            return report.is_current, report.reasons

    def batch_page(self, batch) -> dict:
        response = self.client.get(f"/api/v1/localization/batches/{batch['batch_id']}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def batch_truth(self, batch) -> str | None:
        """Whether the batch's page says its TruthPackage is current."""
        return self.batch_page(batch)["truth_freshness"]


class DownstreamFixtures(LocalizationBatches, GroupHandoffFixtures):
    def product(self, test) -> tuple[str, str]:
        """The test's product in the creative library: its entry and the version in force."""
        with tenant_session(self.context) as session:
            project = session.get(MarketingProjectRecord, test["id"])
            product = session.scalar(select(m.ProductRecord).where(m.ProductRecord.workspace_id == self.context.workspace_id,
                                                                   m.ProductRecord.id == project.product_id))
            entry = session.get(m.LibraryEntryRecord, product.product_profile_entry_id)
            return entry.id, entry.current_version_id

    def offer(self, row, product_version_id, sku="AC-HOME-01", **changes) -> tuple[str, str]:
        """An offer published for the round's landing page, market, placement and currency on this product
        version; it also sells in the market the batches localize to."""
        plan = row["snapshot"]["plan"]
        return publish_offer(self.owner, product_version_id, markets=[plan["market"], MARKET_COUNTRY], sku=sku, **{
            "name": "Acme Charge Home, one unit", "landing_page_url": plan["landing_page"], "valid_from": "2024-01-01",
            "source_market_snapshot": {"market": plan["market"], "placement": plan["placement"], "country": "US",
                                       "locale": "en-US", "currency": plan["currency"]}, **changes})

    def handed_off(self, **group):
        """A group that passed by orders, an offer on the product's version in force, and the group's first
        image handed off with it. The group has a second image unless ``shared`` is turned off."""
        test, project, row, original = self.passed_group(**group)
        image, other = (self.group_images(row, original) + [None])[:2]
        product_entry, product_version = self.product(test)
        offer_entry, offer_version = self.offer(row, product_version)
        decision = self.handoff(row["id"], image, offer_version)
        return SimpleNamespace(test=test, project=project, row=row, image=image, other=other, product_entry=product_entry,
                               product_version=product_version, offer_entry=offer_entry, offer_version=offer_version,
                               decision=decision)

    def shared_reviews(self, image) -> int:
        with tenant_session(self.context) as session:
            return session.scalar(select(func.count()).select_from(m.QualityReviewRecord).where(
                m.QualityReviewRecord.workspace_id == self.context.workspace_id,
                m.QualityReviewRecord.asset_version_id == image))

    def review(self, image, value, supersedes=None) -> str:
        """A review on the Workspace's shared chain."""
        with tenant_session(self.context) as session:
            return create_review(session, self.context, image, value, "Fixture: a review on the shared chain.",
                                 self.context.initiator_id, supersedes_review_id=supersedes).id

    def existing(self, found) -> tuple[bool, str | None]:
        """How the test page shows the handoff: still standing, or why it needs confirming again."""
        [shown] = [e for e in self.options(found.row["id"])["existing"] if e["decision_id"] == found.decision]
        return shown["current"], shown["reason"]


class LocalizationTakesTheHandoffTests(DownstreamFixtures):
    def test_the_handoff_is_a_source_and_stays_one_through_a_new_product_version_until_a_withdrawal(self):
        found = self.handed_off()
        # The source check passes on the round's own review; nothing was written to the shared chain.
        self.assertEqual((self.findings(found.decision), self.source(found.decision, found.image)), ([], ()))
        self.assertIn(found.decision, self.offered())
        self.assertEqual(self.shared_reviews(found.image), 0)

        # A batch on it resolves its TruthPackage.
        batch = self.draft(found)
        prepared = self.prepare(found, batch)
        package = prepared["truth_package_id"]
        self.assertIn(prepared["truth_status"], ("full", "degraded"))
        self.assertEqual((self.fresh(package), self.batch_truth(batch)), ((True, ()), "current"))

        # The product gets a new version: the one the offer points at is superseded, and the creative library
        # leaves the offer as it was.
        newer = self.republish_product(found.product_entry, description="Acme Charge Home, now with a longer cable.")
        self.assertNotEqual(newer, found.product_version)
        self.assertEqual((self.library_version(found.product_version), self.library_version(found.offer_version)),
                         (("superseded", "eligible"), ("effective", "eligible")))
        # The handoff still stands, the source check still passes and the package is not stale.
        self.assertIsNone(self.recheck(found.decision))
        self.assertEqual((self.findings(found.decision), self.source(found.decision, found.image)), ([], ()))
        self.assertIn(found.decision, self.offered())
        self.assertEqual(self.existing(found), (True, None))
        self.assertEqual((self.fresh(package), self.batch_truth(batch)), ((True, ()), "current"))
        # Localization's Worker asks both before every paid step: its database role may read all the answers
        # need (the suite's grant guard checks each statement sent as that role).
        with entered_as(WORKER_ROLE):
            self.assertEqual((self.source(found.decision, found.image), self.fresh(package)), ((), (True, ())))
        # The batch that was in progress goes on: its confirmation asks the source check and the package again.
        confirmed = self.confirm(found, batch)
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual((len(confirmed.json()["item_ids"]), self.batch_page(batch)["phase"]), (1, "running"))
        # Localization can still start on it. A new batch to the same market reuses the package; one to another
        # market resolves a package of its own on the superseded version.
        again = self.draft(found, target=batch["target"])
        self.assertEqual(self.prepare(found, again, prepared["sources"])["truth_package_id"], package)
        later = self.draft(found)
        resolved = self.prepare(found, later)["truth_package_id"]
        self.assertNotEqual(resolved, package)
        self.assertEqual((self.fresh(resolved), self.batch_truth(later)), ((True, ()), "current"))
        # The group's other image is handed off with the same offer.
        self.assertEqual(self.options(found.row["id"])["offers"][0]["id"], found.offer_version)
        self.handoff(found.row["id"], found.other, found.offer_version)

        # The version is withdrawn: the handoff no longer stands, and says why.
        stored = self.records(found.decision)
        service.withdraw_version(self.owner, found.product_version, reason="The product page claimed a longer cable than it has.")
        self.assertEqual(self.recheck(found.decision), "handoff_commercial_version_unavailable")
        for findings in (self.findings(found.decision), self.source(found.decision, found.image)):
            self.assertLessEqual({"product_withdrawn", "handoff_commercial_version_unavailable"}, set(findings))
        self.assertNotIn(found.decision, self.offered())
        self.assertEqual(self.existing(found), (False, "handoff_commercial_version_unavailable"))
        for made, batch_made in ((package, batch), (resolved, later)):
            self.assertEqual((self.fresh(made), self.batch_truth(batch_made)), (
                (False, (f"library_dependency_not_effective:product_version:{found.product_version}",)), "stale"))
        refused = self.draft(found, expect=422)
        self.assertEqual(refused["code"], "batch_validation_failed")
        self.assertIn(f"source_{found.image}:product_withdrawn", refused["findings"])
        # A batch that was prepared and not yet confirmed stops at its next step, on the stale package.
        self.assert_stopped_on_stale_package(found, later, found.product_version)
        # What was written stays as it was.
        after = self.records(found.decision)
        self.assertEqual((after[1].frozen_snapshot_hash, after[2]), (stored[1].frozen_snapshot_hash, stored[2]))

    def test_a_withdrawn_offer_ends_the_handoff_and_stales_the_package(self):
        found = self.handed_off()
        package = self.prepare(found, self.draft(found))["truth_package_id"]
        service.withdraw_version(self.owner, found.offer_version, reason="The offer was published with the wrong quantity.")
        self.assertLessEqual({"offer_withdrawn", "handoff_commercial_version_unavailable"},
                             set(self.source(found.decision, found.image)))
        self.assertEqual(self.existing(found), (False, "handoff_commercial_version_unavailable"))
        self.assertEqual(self.fresh(package),
                         (False, (f"library_dependency_not_effective:offer_version:{found.offer_version}",)))

    def test_the_offer_version_rule_did_not_change(self):
        """Only the product version may be superseded: an offer that got a new version ends the handoff, and
        the package made with it is stale."""
        found = self.handed_off()
        package = self.prepare(found, self.draft(found))["truth_package_id"]
        with tenant_session(self.context) as session:
            content = dict(session.get(m.LibraryVersionRecord, found.offer_version).content_json)
        newer = republish_offer(self.owner, found.offer_entry, {**content, "item": {"sku": "AC-HOME-01", "quantity": 2}})
        self.assertEqual(self.library_version(found.offer_version)[0], "superseded")
        self.assertIn("handoff_commercial_version_unavailable", self.source(found.decision, found.image))
        self.assertEqual(self.fresh(package),
                         (False, (f"library_dependency_not_effective:offer_version:{found.offer_version}",)))
        # The newer offer is one the image can be handed off with again.
        self.assertNotEqual(self.handoff(found.row["id"], found.image, newer), found.decision)

    def test_only_sources_a_test_project_handed_off_read_the_product_version_as_not_withdrawn(self):
        found = self.handed_off()
        other = self._make_context()
        with tenant_session(self.context) as session:
            version = session.get(m.ExperimentDecisionRecord, found.decision).experiment_version_id
            self.assertEqual(product_version_rule_for(session, self.context, [version]), PRODUCT_VERSION_NOT_WITHDRAWN)
            # No source, or one that is not such a handoff among them, keeps the rule every other batch has.
            self.assertEqual(product_version_rule_for(session, self.context, []), PRODUCT_VERSION_EFFECTIVE)
            self.assertEqual(product_version_rule_for(session, self.context, [version, "ev_not_a_handoff"]),
                             PRODUCT_VERSION_EFFECTIVE)
        with tenant_session(other) as session:
            self.assertEqual(product_version_rule_for(session, other, [version]), PRODUCT_VERSION_EFFECTIVE)
        # A second source whose proof names no group, as a plan-first round's proof reads.
        second = self.handoff(found.row["id"], found.other, found.offer_version)
        with tenant_session(self.context) as session:
            plain = session.get(m.ExperimentVersionRecord, session.get(m.ExperimentDecisionRecord, second).experiment_version_id)
            self.assertEqual(product_version_rule_for(session, self.context, [version, plain.id]), PRODUCT_VERSION_NOT_WITHDRAWN)
            snapshot = dict(plain.frozen_snapshot_json)
            snapshot["marketing_evidence_handoff"] = {key: value for key, value in snapshot["marketing_evidence_handoff"].items()
                                                      if key not in ("basis", "group")}
            plain.frozen_snapshot_json = snapshot
            session.flush()
            self.assertEqual(product_version_rule_for(session, self.context, [version, plain.id]), PRODUCT_VERSION_EFFECTIVE)
            self.assertEqual(product_version_rule_for(session, self.context, [plain.id]), PRODUCT_VERSION_EFFECTIVE)
            session.rollback()

    def test_a_batch_runs_on_the_two_versions_the_handoff_recorded(self):
        found = self.handed_off()
        newer = self.republish_product(found.product_entry, description="Acme Charge Home, now with a longer cable.")
        refused = self.draft(found, expect=422, product_version_id=newer)
        self.assertEqual(refused["findings"], [f"source_{found.image}:product_offer_mismatch"])


class ProductEntryTests(DownstreamFixtures):
    def test_an_offer_on_an_earlier_version_of_the_tests_product_hands_off(self):
        """Passing one more ad publishes a new product version; the offer made before it still fits."""
        test, _, row, original = self.passed_group()
        image = self.group_images(row, original)[0]
        entry, version = self.product(test)
        _, offer = self.offer(row, version)
        self.republish_product(entry, description="Acme Charge Home, now with a longer cable.")
        self.assertEqual(self.library_version(version)[0], "superseded")
        self.assertEqual([o["id"] for o in self.options(row["id"])["offers"]], [offer])
        decision = self.handoff(row["id"], image, offer)
        self.assertEqual(self.records(decision)[1].product_version_id, version)
        self.assertEqual(self.source(decision, image), ())

    def test_renaming_the_product_does_not_touch_the_handoff(self):
        found = self.handed_off()
        name = found.row["snapshot"]["understanding"]["product_name"]
        newer = self.republish_product(found.product_entry, name=name + " Plus")
        self.assertEqual(self.source(found.decision, found.image), ())
        # An offer on the renamed version is the same product: the entry is compared, not the name.
        _, renamed = self.offer(found.row, newer, sku="AC-HOME-02")
        self.assertIn(renamed, [o["id"] for o in self.options(found.row["id"])["offers"]])
        self.handoff(found.row["id"], found.other, renamed)

    def test_a_product_row_that_carries_its_library_entrys_id_is_that_entry(self):
        """An older shape: a product taken from the library that had no row of its own was given one with the
        entry's id and no link to the entry (``generation.selection.product_input``)."""
        test, _, row, original = self.passed_group()
        image = self.group_images(row, original)[0]
        entry, version = self.product(test)
        _, offer = self.offer(row, version)

        def product_row(product_id):
            with tenant_session(self.context) as session:
                session.add(m.ProductRecord(id=product_id, workspace_id=self.context.workspace_id, name="Acme Charge Home"))
                session.flush()
                session.get(MarketingProjectRecord, test["id"]).product_id = product_id

        product_row(entry)
        self.assertEqual([o["id"] for o in self.options(row["id"])["offers"]], [offer])
        decision = self.handoff(row["id"], image, offer)
        self.assertEqual(self.source(decision, image), ())
        # A product with no entry in the library has no offer that fits.
        product_row(m.new_id("prod"))
        self.assertEqual(self.options(row["id"])["offers"], [])
        self.assertEqual(self.recheck(decision), "handoff_product_mismatch")

    def test_a_version_the_library_blocked_or_of_an_archived_product_is_not_taken(self):
        found = self.handed_off()
        self.republish_product(found.product_entry, description="Acme Charge Home, now with a longer cable.")
        for record, key, column, value in ((m.LibraryVersionRecord, found.product_version, "eligibility", "blocked"),
                                           (m.LibraryEntryRecord, found.product_entry, "lifecycle", "archived")):
            with self.subTest(column=column):
                self.assertIsNone(self.recheck(found.decision))
                with tenant_session(self.context) as session:
                    stored = session.get(record, key)
                    before = getattr(stored, column)
                    setattr(stored, column, value)
                self.assertEqual(self.recheck(found.decision), "handoff_commercial_version_unavailable")
                self.assertEqual(self.options(found.row["id"])["offers"], [])
                with tenant_session(self.context) as session:
                    setattr(session.get(record, key), column, before)

    def test_an_offer_of_another_product_with_the_same_name_is_refused(self):
        test, _, row, original = self.passed_group()
        image = self.group_images(row, original)[0]
        name = row["snapshot"]["understanding"]["product_name"]
        entry = service.create_entry(self.owner, entry_type="product", display_name=name, content={
            "name": name, "description": "Another product that carries the same name.", "audience": "Drivers who charge at home"})
        namesake = service.publish(self.owner, entry["id"], entry["draft"]["revision"])["id"]
        _, offer = self.offer(row, namesake)
        self.assertEqual(self.options(row["id"])["offers"], [])
        self.refused(row["id"], image, offer, "handoff_product_mismatch")

    def test_an_offer_on_a_withdrawn_version_of_the_product_is_refused(self):
        test, _, row, original = self.passed_group()
        image = self.group_images(row, original)[0]
        entry, version = self.product(test)
        _, offer = self.offer(row, version)
        self.republish_product(entry, description="Acme Charge Home, now with a longer cable.")
        service.withdraw_version(self.owner, version, reason="The product page claimed a longer cable than it has.")
        self.assertEqual(self.options(row["id"])["offers"], [])
        self.refused(row["id"], image, offer, "handoff_commercial_version_unavailable")


class SharedReviewTests(DownstreamFixtures):
    def test_no_shared_review_is_not_a_problem_and_only_one_that_did_not_pass_holds_the_ad_back(self):
        found = self.handed_off()
        self.assertEqual((self.shared_reviews(found.image), self.source(found.decision, found.image)), (0, ()))
        review = None
        for value, finding in {"rejected": "review_rejected", "needs_changes": "review_needs_changes"}.items():
            review = self.review(found.image, value, supersedes=review)
            findings = self.source(found.decision, found.image)
            self.assertIn(finding, findings)
            self.assertNotIn("no_approved_review", findings)
            self.assertNotIn(found.decision, self.offered())
            self.assertFalse(self.existing(found)[0])
            self.assertEqual(self.draft(found, expect=422)["code"], "batch_validation_failed")
        # Cleared, the shared chain says nothing again.
        self.review(found.image, "cleared", supersedes=review)
        self.assertEqual(self.source(found.decision, found.image), ())
        self.assertIn(found.decision, self.offered())
        self.assertEqual(self.existing(found), (True, None))

    def test_an_ad_the_shared_chain_approved_before_the_round_was_evaluated_is_a_source_too(self):
        test, project, row = self.elements_ladder("byok", shared=True)
        original = row["snapshot"]["plan"]["groups"][0]
        image = self.pictures(project, "c1_1")[0]
        self.review(image, "approved")
        row = self.play(test["id"], lambda _, group: {"purchases": "2" if group == original["id"] else "0"})
        _, offer = self.offer(row, self.product(test)[1])
        decision = self.handoff(row["id"], image, offer)
        self.assertEqual((self.findings(decision), self.source(decision, image)), ([], ()))

    def test_an_ad_sent_back_in_qc_afterwards_is_not_a_source(self):
        """No shared review stands in for the ad's own state: Localization opens no new batch on an ad that was
        rejected after it was handed off, and says why."""
        found = self.handed_off(shared=False, orders="5")
        self.pass_ads(found.project, "c1_1", decision="rejected")
        with patch.object(config, "PASS_IS_CHECK_ENABLED", True):
            self.assertEqual(self.source(found.decision, found.image), ("marketing_handoff_ad_not_exportable",))
            self.assertNotIn(found.decision, self.offered())
            self.assertIn(f"source_{found.image}:marketing_handoff_ad_not_exportable", self.draft(found, expect=422)["findings"])


class PlanFirstSourceTests(LocalizationBatches, MarketingWorkflowFixtures):
    """What a plan-first round hands off keeps the rules it had (ADR 0021, "不变的"), here through a batch."""
    confirmed = evidence_tests.TestMarketingEvidenceHandoff.confirmed
    evaluated_real_contract = evidence_tests.TestMarketingEvidenceHandoff.evaluated_real_contract
    handoff = evidence_tests.TestMarketingEvidenceHandoff.handoff

    def test_its_package_goes_stale_and_its_handoff_ends_when_the_product_gets_a_new_version(self):
        row = self.evaluated_real_contract()
        plan = row["snapshot"]["plan"]
        product_entry, product_version = publish_product(self.owner, row["snapshot"]["understanding"]["product_name"])
        offer_entry, offer_version = publish_offer(self.owner, product_version, markets=["US", MARKET_COUNTRY], sku="adapter", **{
            "name": "Confirmed adapter offer", "landing_page_url": plan["landing_page"], "valid_from": "2024-01-01",
            "source_market_snapshot": {"market": "US", "placement": "feed", "country": "US", "locale": "en-US",
                                       "currency": "USD"}})
        response = self.handoff(row, offer_version)
        self.assertEqual(response.status_code, 201, response.text)
        found = SimpleNamespace(image=row["evaluation"]["qualified_asset_version_ids"][0], decision=response.json()["id"],
                                product_version=product_version, offer_entry=offer_entry, offer_version=offer_version)
        self.assertEqual(self.source(found.decision, found.image), ())
        batch = self.draft(found)
        package = self.prepare(found, batch)["truth_package_id"]
        self.assertEqual((self.fresh(package), self.batch_truth(batch)), ((True, ()), "current"))

        self.republish_product(product_entry, description="Compact 65W GaN charger, now in white.")
        self.assertEqual(self.library_version(product_version), ("superseded", "eligible"))
        self.assertEqual(self.source(found.decision, found.image), ("handoff_commercial_version_unavailable",))
        self.assertNotIn(found.decision, self.offered())
        self.assertEqual((self.fresh(package), self.batch_truth(batch)), (
            (False, (f"library_dependency_not_effective:product_version:{product_version}",)), "stale"))
        # Neither a new batch nor the one in progress goes on.
        self.assertIn(f"source_{found.image}:handoff_commercial_version_unavailable", self.draft(found, expect=422)["findings"])
        self.assert_stopped_on_stale_package(found, batch, product_version)


class OtherWorkspaceAndNonMemberTests(DownstreamFixtures):
    def setUp(self):
        super().setUp()
        self.found = self.handed_off()
        self.batch = self.draft(self.found)
        self.package = self.prepare(self.found, self.batch)["truth_package_id"]

    def counts(self) -> tuple:
        with tenant_session(self.context) as session:
            return tuple(session.scalar(select(func.count()).select_from(record)) for record in (
                m.LocalizationBatchRecord, m.LocalizationBatchSourceRecord, m.TruthPackageRecord))

    def test_another_workspace_neither_sees_nor_uses_the_handoff(self):
        found, owner, before = self.found, self.context, self.counts()
        other = self._make_context()
        self.use(other)
        try:
            self.assertEqual(self.offered(), [])
            self.assertEqual(self.source(found.decision, found.image, other), ("no_decision",))
            with tenant_session(other) as session:
                self.assertEqual(list_eligible_winners(session, other), [])
            self.assertEqual(self.fresh(self.package, other), (False, ("truth_package_not_found",)))
            read = self.client.get(f"/api/v1/localization/batches/{self.batch['batch_id']}")
            self.assertEqual((read.status_code, read.json()["code"]), (404, "localization_not_found"))
            refused = self.draft(found, expect=422)
            self.assertIn(f"source_{found.image}:no_decision", refused["findings"])
            started = self.client.post(f"/api/v1/localization/batches/{self.batch['batch_id']}/start-preparation",
                                       headers={"Idempotency-Key": m.new_id("ik"), "If-Match": "1"},
                                       json={"truth_resolution_policy_version_id": "libver_missing", "manual_fact_set_version_id": None,
                                             "analysis_recipe_hash": "recipe", "analysis_provider": "mock-vision",
                                             "analysis_model": "mock-vision-1", "analysis_adapter_version": "mock-v1"})
            self.assertEqual((started.status_code, started.json()["code"]), (404, "localization_not_found"))
        finally:
            self.use(owner)
        self.assertEqual(self.counts(), before)
        self.assertEqual(self.source(found.decision, found.image), ())

    def test_a_request_without_a_verified_member_is_refused(self):
        before = self.counts()
        app.dependency_overrides.pop(request_tenant_context)
        try:
            with patch.object(config, "LOCAL_IDENTITY_ENABLED", False):
                responses = [
                    self.client.get("/api/v1/localization/workspace"),
                    self.client.get(f"/api/v1/localization/batches/{self.batch['batch_id']}"),
                    self.client.post("/api/v1/localization/batches", headers={"Idempotency-Key": m.new_id("ik")}, json={
                        "product_version_id": self.found.product_version, "offer_version_id": self.found.offer_version,
                        "truth_data_mode": "real", "provider_execution_mode": "mock",
                        "sources": [{"asset_version_id": self.found.image, "decision_id": self.found.decision}],
                        "market_targets": [{"market_policy_version_id": "mpv_missing", "market": "RT0000"}]}),
                ]
        finally:
            app.dependency_overrides[request_tenant_context] = lambda: self.context
        for response in responses:
            self.assertEqual((response.status_code, response.json()["code"]), (401, "delegated_identity_required"), response.text)
        self.assertEqual(self.counts(), before)
