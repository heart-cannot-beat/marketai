"""Handing a group's images to Localization from the test page (#420, ads-first step 3 design §5.4, §5.5).

One confirmation hands off the chosen images of a group that passed by orders: with an offer that fits, or -- when
there is none -- with the one the short form publishes into the creative library in the same transaction. Owner
and Member may both confirm with an offer that fits; only an Owner may publish one. A test whose market
Localization does not take as a source is not handed off at all.

The rounds are the real (BYOK) elements rounds of ``tests.test_marketing_group_handoff``: Acme Charge Home ads,
from 2025-03-01 for 7 days. No paid call is made and nothing is sent to Meta.
"""
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy import func, select

from app import config
from app.adapters.persistence import models as m
from app.adapters.persistence.database import tenant_session
from app.library import service as library
from app.main import app
from app.marketing.evidence_handoff import ACCEPTED_SOURCE, OFFER_ORIGIN, source_accepted, source_context
from app.marketing.handoff_contracts import ConfirmedGroupHandoffEnvelope
from app.platform.http_identity import request_tenant_context
from tests.support.offers import publish_offer
from tests.test_group_handoff_downstream import DownstreamFixtures, LocalizationBatches
from tests.test_marketing_workflow import MarketingWorkflowFixtures
import tests.test_marketing_evidence_handoff as evidence_tests


class TestPageFixtures(DownstreamFixtures):
    FORM = {"sku": "AC-HOME-01", "quantity": 1}

    def setUp(self):
        super().setUp()
        self.member = replace(self.context, role="member")
        self.use(self.owner)

    def confirm(self, row, images, *, offer=None, form=None, expect=201, key=None, revision=None, **changes):
        """Confirm on the test page: the chosen images with an offer that fits, or with the short form."""
        current = self.round_row(row["id"])
        body = {"evaluation_id": current["evaluation"]["id"], "asset_version_ids": list(images),
                "confirms_tested_context": True, **({"offer_version_id": offer} if offer else {}),
                **({"offer": form} if form else {}), **changes}
        response = self.client.post(f"/api/v1/marketing/rounds/{row['id']}/evidence-handoff/group",
                                    headers=self.headers(revision or current["revision"], key), json=body)
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 201:
            ConfirmedGroupHandoffEnvelope.model_validate(response.json())
            return response.json()["data"]
        return response.json()

    def refused_to_confirm(self, row, images, code, status=409, **given):
        before = self.everything()
        refusal = self.confirm(row, images, expect=status, **given)
        self.assertEqual(refusal["code"], code, refusal)
        self.assertEqual(self.everything(), before)
        return refusal

    def offers(self) -> tuple:
        """How many offer entries, versions, drafts and library events this Workspace has."""
        with tenant_session(self.context) as session:
            workspace = self.context.workspace_id
            return (
                session.scalar(select(func.count()).select_from(m.LibraryEntryRecord).where(
                    m.LibraryEntryRecord.workspace_id == workspace, m.LibraryEntryRecord.entry_type == "offer")),
                session.scalar(select(func.count()).select_from(m.LibraryVersionRecord).where(
                    m.LibraryVersionRecord.workspace_id == workspace, m.LibraryVersionRecord.entry_type == "offer")),
                session.scalar(select(func.count()).select_from(m.LibraryDraftRecord).where(
                    m.LibraryDraftRecord.workspace_id == workspace)),
                session.scalar(select(func.count()).select_from(m.LibraryEventRecord).where(
                    m.LibraryEventRecord.workspace_id == workspace)),
            )

    def everything(self) -> tuple:
        return self.written() + self.offers()

    def offer_version(self, version_id):
        with tenant_session(self.context) as session:
            version = session.get(m.LibraryVersionRecord, version_id)
            entry = session.get(m.LibraryEntryRecord, version.entry_id)
            draft = session.scalar(select(m.LibraryDraftRecord).where(m.LibraryDraftRecord.entry_id == entry.id))
            return SimpleNamespace(
                id=version.id, entry_id=entry.id, content=dict(version.content_json), state=version.state,
                eligibility=version.eligibility, origin=version.origin_command, version_no=version.version_no,
                published_by=version.published_by, current=entry.current_version_id, name=entry.display_name,
                draft_base=draft.base_version_id, draft_content=dict(draft.content_json))

    def existing(self, row) -> list[tuple]:
        return [(e["asset_version_id"], e["current"], e["reason"]) for e in self.options(row["id"])["existing"]]


class OwnerShortFormTests(TestPageFixtures):
    def test_an_owner_publishes_the_offer_and_hands_off_the_chosen_images_in_one_step(self):
        test, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        product_entry, product_version = self.product(test)
        plan = row["snapshot"]["plan"]

        # What the page reads before anything is confirmed: the group, its images with their own numbers, no
        # offer that fits yet, and what the short form would publish besides the SKU and the quantity.
        found = self.options(row["id"])
        self.assertEqual(found["offers"], [])
        self.assertEqual(found["existing"], [])
        self.assertTrue(found["source_accepted"])
        self.assertTrue(found["can_publish_offer"])
        self.assertIsNone(found["offer_form_reason"])
        self.assertEqual(found["offer_form"], {
            "product": row["snapshot"]["understanding"]["product_name"], "landing_page": plan["landing_page"],
            "market": "US", "placement": plan["placement"], "locale": "en-US", "country": "US", "currency": "USD",
            "valid_from": "2025-03-01"})
        [group] = found["groups"]
        self.assertEqual([(a["asset_version_id"], a["available"], a["spend"], a["purchases"]) for a in group["assets"]],
                         [(first, True, "91.00", "14"), (second, True, "91.00", "14")])

        before = self.offers()
        key = m.new_id("key")
        form = {"sku": "  AC-HOME-01 ", "quantity": 2, "variant_label": "White", "valid_to": None}
        confirmed = self.confirm(row, [first, second], form=form, key=key)
        self.assertTrue(confirmed["offer_published"])
        self.assertEqual(len(confirmed["decision_ids"]), 2)
        self.assertEqual((confirmed["evidence_origin"], confirmed["no_meta_writes"]), ("marketing_business_target", True))

        # The offer is a new entry of the creative library, published by the Owner through the library's own
        # command: the product's version in force, the round's landing page, market, source market and first
        # day, and what the Owner typed. No price.
        offer = self.offer_version(confirmed["offer_version_id"])
        self.assertEqual(self.offers(), (before[0] + 1, before[1] + 1, before[2] + 1, before[3] + 2))
        self.assertEqual((offer.state, offer.eligibility, offer.origin, offer.version_no, offer.published_by),
                         ("effective", "eligible", OFFER_ORIGIN, 1, self.owner.initiator_id))
        self.assertEqual(offer.content, {
            "name": f"{found['offer_form']['product']} · White · AC-HOME-01 × 2", "product_version_id": product_version,
            "item": {"sku": "AC-HOME-01", "quantity": 2, "variant_label": "White"},
            "landing_page_url": plan["landing_page"], "market_scope": ["US"], "valid_from": "2025-03-01",
            "source_market_snapshot": {"market": "US", "placement": plan["placement"], "locale": "en-US",
                                       "country": "US", "currency": "USD"}})
        self.assertNotIn("price", offer.content)
        self.assertEqual((offer.current, offer.name), (offer.id, offer.content["name"]))
        # The library shows no pending change: the Draft is based on what was published.
        self.assertEqual((offer.draft_base, offer.draft_content), (offer.id, offer.content))
        shown = library.get_entry(self.owner, offer.entry_id)
        self.assertEqual((shown["entry_type"], shown["current_version_id"]), ("offer", offer.id))

        # One handoff per image, each on the group and on that offer, each a source Localization takes.
        for image, decision_id in zip((first, second), confirmed["decision_ids"]):
            decision, version, proof, _, projection, _ = self.records(decision_id)
            self.assertEqual((proof["basis"], proof["asset_version_id"], proof["group"]["asset_version_ids"]),
                             ("group", image, [first, second]))
            self.assertEqual((version.offer_version_id, version.product_version_id, projection.offer_version_id),
                             (offer.id, product_version, offer.id))
            self.assertEqual(decision.actor_id, self.owner.initiator_id)
            self.assertEqual(self.source(decision_id, image), ())
        self.assertEqual(self.existing(row), [(first, True, None), (second, True, None)])
        # From now on the offer is one that fits: the next confirmation chooses it instead of typing again.
        [listed] = self.options(row["id"])["offers"]
        self.assertEqual((listed["id"], listed["item"]["sku"], listed["label"]), (offer.id, "AC-HOME-01", offer.name))

        # The same request again answers the same and writes nothing more.
        after = self.everything()
        self.assertEqual(self.confirm(row, [first, second], form=form, key=key), confirmed)
        self.assertEqual(self.everything(), after)

    def test_a_later_short_form_offer_leaves_the_earlier_handoff_standing(self):
        _, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        earlier = self.confirm(row, [first], form=self.FORM)
        later = self.confirm(row, [second], form={"sku": "AC-HOME-02", "quantity": 1})
        old, new = self.offer_version(earlier["offer_version_id"]), self.offer_version(later["offer_version_id"])
        # A new entry each time, never a new version of the earlier entry: that one is still in force.
        self.assertNotEqual(old.entry_id, new.entry_id)
        self.assertEqual((old.state, old.version_no, new.state, new.version_no), ("effective", 1, "effective", 1))
        self.assertEqual(self.existing(row), [(first, True, None), (second, True, None)])
        self.assertEqual(self.source(earlier["decision_ids"][0], first), ())
        self.assertEqual({o["id"] for o in self.options(row["id"])["offers"]}, {old.id, new.id})

    def test_the_offer_can_be_withdrawn_as_any_other_and_the_images_confirmed_again(self):
        _, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        confirmed = self.confirm(row, [first, second], form=self.FORM)
        library.withdraw_version(self.owner, confirmed["offer_version_id"], reason="The bundle changed.")
        # The page says each needs confirming again and why; the records stay.
        self.assertEqual(self.existing(row), [(first, False, "handoff_commercial_version_unavailable"),
                                              (second, False, "handoff_commercial_version_unavailable")])
        self.assertEqual(self.options(row["id"])["offers"], [])
        again = self.confirm(row, [first], form={"sku": "AC-HOME-01B", "quantity": 1})
        self.assertNotIn(again["decision_ids"][0], confirmed["decision_ids"])
        self.assertEqual(self.existing(row), [(first, False, "handoff_commercial_version_unavailable"),
                                              (second, False, "handoff_commercial_version_unavailable"),
                                              (first, True, None)])

    def test_a_refusal_at_any_step_writes_neither_the_offer_nor_a_handoff(self):
        test, project, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        other = next(e["asset_version_id"] for e in row["handoff"]["entries"] if e["asset_version_id"] not in (first, second))

        # An image whose group did not pass, chosen beside one that may go: the offer the first step published
        # is not kept and the first image is not handed off either.
        self.refused_to_confirm(row, [first, other], "marketing_group_not_qualified", form=self.FORM)
        # The offer itself is refused after it was made: it ends before the round did, or before today.
        self.refused_to_confirm(row, [first], "handoff_offer_not_applicable", form={**self.FORM, "valid_to": "2025-03-05"})
        # The library refuses the content: the last day is before the first.
        refusal = self.refused_to_confirm(row, [first], "handoff_offer_invalid", status=422,
                                          form={**self.FORM, "valid_to": "2025-02-01"})
        self.assertEqual(refusal["params"]["findings"], ["offer_validity_range"])
        # The round moved on since the page was read.
        self.refused_to_confirm(row, [first], "stale_round_revision", form=self.FORM, revision=row["revision"] + 7)
        # Not confirmed.
        self.refused_to_confirm(row, [first], "handoff_confirmation_required", status=422, form=self.FORM,
                                confirms_tested_context=False)
        # Neither an offer nor the short form, both, a blank SKU, no image, the same image twice.
        for given in ({}, {"offer": "libver_any", "form": self.FORM}, {"form": {"sku": "  ", "quantity": 1}},
                      {"form": {"sku": "AC-HOME-01", "quantity": 0}}, {"form": {"sku": "AC-HOME-01", "price": "19.99"}}):
            with self.subTest(given=given):
                before = self.everything()
                self.confirm(row, [first], expect=422, **given)
                self.assertEqual(self.everything(), before)
        for images in ([], [first, first]):
            with self.subTest(images=images):
                self.confirm(row, images, expect=422, form=self.FORM)
        # An ad that may no longer be exported, chosen beside one that may.
        self.pass_ads(project, "c1_1", decision="rejected")
        with patch.object(config, "PASS_IS_CHECK_ENABLED", True):
            refusal = self.refused_to_confirm(row, [second, first], "marketing_handoff_ad_not_exportable", form=self.FORM)
        self.assertEqual(self.options(row["id"])["existing"], [])

    def test_a_product_with_no_version_in_force_has_no_short_form(self):
        test, _, row, original = self.passed_group()
        [first, _] = self.group_images(row, original)
        entry, version = self.product(test)
        library.withdraw_version(self.owner, version, reason="Wrong product.")
        found = self.options(row["id"])
        self.assertEqual((found["offer_form"], found["offer_form_reason"], found["source_accepted"]),
                         (None, "handoff_product_not_published", True))
        self.refused_to_confirm(row, [first], "handoff_product_not_published", form=self.FORM)


class MemberTests(TestPageFixtures):
    def test_a_member_confirms_with_an_offer_that_fits_and_cannot_use_the_short_form(self):
        test, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        self.use(self.member)
        found = self.options(row["id"])
        # The Member sees the same images and what the form would publish, and that an Owner has to make it.
        self.assertFalse(found["can_publish_offer"])
        self.assertIsNotNone(found["offer_form"])
        self.assertEqual(found["offers"], [])
        refusal = self.refused_to_confirm(row, [first], "handoff_offer_owner_required", status=403, form=self.FORM)
        self.assertEqual(refusal["status"], 403)

        # Once an Owner has published an offer that fits, the Member confirms with it.
        _, version = self.product(test)
        _, offer = self.offer(row, version)
        [listed] = self.options(row["id"])["offers"]
        self.assertEqual(listed["id"], offer)
        before = self.offers()
        confirmed = self.confirm(row, [first, second], offer=offer)
        self.assertEqual((confirmed["offer_published"], confirmed["offer_version_id"]), (False, offer))
        self.assertEqual(self.offers(), before)
        for decision_id in confirmed["decision_ids"]:
            decision, _, _, confirmation, _, _ = self.records(decision_id)
            self.assertEqual((decision.actor_id, confirmation.role), (self.member.initiator_id, "member"))
        self.assertEqual(self.existing(row), [(first, True, None), (second, True, None)])
        # Still no short form for the Member, also with an offer on the list.
        self.refused_to_confirm(row, [first], "handoff_offer_owner_required", status=403,
                                form={"sku": "AC-HOME-09", "quantity": 1})


class OfferThatDoesNotFitTests(TestPageFixtures):
    def test_an_offer_that_does_not_fit_is_not_offered_and_is_refused(self):
        test, _, row, original = self.passed_group()
        [first, _] = self.group_images(row, original)
        plan = row["snapshot"]["plan"]
        _, version = self.product(test)
        snapshot = {"market": "US", "placement": plan["placement"], "country": "US", "locale": "en-US", "currency": "USD"}
        _, fits = self.offer(row, version, sku="AC-FITS")
        wrong = {
            "another landing page": (self.offer(row, version, sku="AC-LP", landing_page_url="https://acme-charge.example/other")[1],
                                     "handoff_context_mismatch"),
            "another currency": (self.offer(row, version, sku="AC-EUR", source_market_snapshot={**snapshot, "currency": "EUR"})[1],
                                 "handoff_context_mismatch"),
            "another placement": (self.offer(row, version, sku="AC-PL", source_market_snapshot={**snapshot, "placement": "Reels"})[1],
                                  "handoff_context_mismatch"),
            "starts after the round": (self.offer(row, version, sku="AC-LATE", valid_from="2025-03-02")[1],
                                       "handoff_offer_not_applicable"),
            "ended": (self.offer(row, version, sku="AC-ENDED", valid_to="2025-06-30")[1], "handoff_offer_not_applicable"),
            "a source Localization does not take": (
                self.offer(row, version, sku="AC-GB", source_market_snapshot={**snapshot, "locale": "en-GB"})[1],
                "handoff_source_market_not_accepted"),
        }
        elsewhere = publish_offer(self.owner, version, markets=["CA"], sku="AC-CA", name="Acme Charge Home, Canada",
                                  landing_page_url=plan["landing_page"], valid_from="2024-01-01",
                                  source_market_snapshot=snapshot)[1]
        wrong["another market"] = (elsewhere, "handoff_offer_not_applicable")
        self.assertEqual([o["id"] for o in self.options(row["id"])["offers"]], [fits])
        for why, (offer, code) in wrong.items():
            with self.subTest(why=why):
                self.refused_to_confirm(row, [first], code, offer=offer)
        self.refused_to_confirm(row, [first], "handoff_commercial_version_unavailable", offer="libver_missing")
        self.assertEqual(self.confirm(row, [first], offer=fits)["offer_version_id"], fits)


class SourceMarketRuleTests(TestPageFixtures):
    def test_the_locale_comes_from_the_ad_language_and_the_market(self):
        def row(market, language, currency="USD"):
            return SimpleNamespace(snapshot_json={"plan": {"market": market, "ad_language": language,
                                                           "currency": currency, "placement": "Meta automatic"}})
        self.assertEqual(ACCEPTED_SOURCE, {"locale": "en-US", "country": "US", "currency": "USD"})
        self.assertEqual(source_context(row("US", "en-US")), {
            "market": "US", "placement": "Meta automatic", "locale": "en-US", "country": "US", "currency": "USD"})
        # A bare language takes the market's country; a language that names its region is used as it is.
        self.assertEqual(source_context(row("US", "en"))["locale"], "en-US")
        self.assertEqual(source_context(row("US", "EN"))["locale"], "en-US")
        self.assertEqual(source_context(row("CA", "fr"))["locale"], "fr-CA")
        self.assertEqual(source_context(row("US", "en-GB"))["locale"], "en-GB")
        self.assertEqual(source_context(row("US", "zh-Hans-CN"))["locale"], "zh-Hans-CN")
        # However the letters were typed, it is the same locale.
        self.assertEqual(source_context(row("US", "en-us"))["locale"], "en-US")
        self.assertEqual(source_context(row("US", "EN-US"))["locale"], "en-US")
        self.assertEqual(source_context(row("US", "ZH-hans-cn"))["locale"], "zh-Hans-CN")
        accepted = {("US", "en-US", "USD"): True, ("US", "en", "USD"): True, ("US", "en-us", "USD"): True,
                    ("US", "EN-US", "USD"): True, ("US", "en-GB", "USD"): False,
                    ("US", "es", "USD"): False, ("US", "en-US", "EUR"): False, ("CA", "en-US", "USD"): False,
                    ("CA", "en", "USD"): False, ("United States", "en-US", "USD"): False, ("us", "en-US", "USD"): False,
                    ("USA", "en-US", "USD"): False, ("", "en-US", "USD"): False, ("US", "", "USD"): False,
                    ("US", "english", "USD"): False}
        for given, expected in accepted.items():
            with self.subTest(given=given):
                self.assertEqual(source_accepted(row(*given)), expected)
                if not expected and given[0] not in ("US", "CA"):
                    self.assertIsNone(source_context(row(*given)))


class MarketWrittenOutTests(TestPageFixtures):
    """A test whose market is free text, as the API still takes it, is not a source Localization can read."""
    MARKET = "United States"

    def test_nothing_is_offered_and_nothing_can_be_confirmed(self):
        test, _, row, original = self.passed_group()
        first, second = self.group_images(row, original)
        found = self.options(row["id"])
        self.assertEqual((found["source_accepted"], found["offer_form"], found["offer_form_reason"]),
                         (False, None, "handoff_source_market_not_accepted"))
        self.assertEqual((found["assets"], found["offers"]), ([], []))
        [group] = found["groups"]
        self.assertEqual([(a["asset_version_id"], a["available"], a["reason"]) for a in group["assets"]],
                         [(first, False, "handoff_source_market_not_accepted"),
                          (second, False, "handoff_source_market_not_accepted")])
        self.refused_to_confirm(row, [first], "handoff_source_market_not_accepted", form=self.FORM)
        _, offer = self.commercial_versions(row)
        self.refused_to_confirm(row, [first], "handoff_source_market_not_accepted", offer=offer)
        # The single-image command the test page no longer uses answers the same.
        self.refused(row["id"], first, offer, "handoff_source_market_not_accepted")


class AnotherCountryTests(TestPageFixtures):
    """English ads for Canada: a two-letter market, but not the source Localization takes."""
    MARKET = "CA"

    def test_nothing_is_offered_and_nothing_can_be_confirmed(self):
        _, _, row, original = self.passed_group()
        [first, _] = self.group_images(row, original)
        found = self.options(row["id"])
        self.assertEqual((found["source_accepted"], found["offer_form"], found["assets"]), (False, None, []))
        self.refused_to_confirm(row, [first], "handoff_source_market_not_accepted", form=self.FORM)


class OtherWorkspaceAndNonMemberTests(TestPageFixtures):
    def setUp(self):
        super().setUp()
        self.test, _, self.row, original = self.passed_group()
        self.first, self.second = self.group_images(self.row, original)
        _, version = self.product(self.test)
        _, self.fits = self.offer(self.row, version)

    def post(self, body):
        return self.client.post(f"/api/v1/marketing/rounds/{self.row['id']}/evidence-handoff/group",
                                headers=self.headers(self.row["revision"]), json=body)

    def bodies(self):
        base = {"evaluation_id": self.row["evaluation"]["id"], "asset_version_ids": [self.first], "confirms_tested_context": True}
        return [{**base, "offer_version_id": self.fits}, {**base, "offer": self.FORM}]

    def test_another_workspace_neither_reads_the_options_nor_confirms(self):
        before = self.everything()
        other = replace(self._make_context(), role="owner")
        self.use(other)
        try:
            read = self.client.get(f"/api/v1/marketing/rounds/{self.row['id']}/evidence-handoff")
            self.assertEqual((read.status_code, read.json()["code"]), (404, "round_not_found"), read.text)
            for body in self.bodies():
                refused = self.post(body)
                self.assertEqual((refused.status_code, refused.json()["code"]), (404, "round_not_found"), refused.text)
            with tenant_session(other) as session:
                self.assertEqual(session.scalar(select(func.count()).select_from(m.LibraryEntryRecord).where(
                    m.LibraryEntryRecord.workspace_id == other.workspace_id)), 0)
        finally:
            self.use(self.owner)
        self.assertEqual(self.everything(), before)

    def test_a_request_without_a_verified_member_is_refused(self):
        before = self.everything()
        app.dependency_overrides.pop(request_tenant_context)
        try:
            with patch.object(config, "LOCAL_IDENTITY_ENABLED", False):
                responses = [self.post(body) for body in self.bodies()]
        finally:
            self.use(self.owner)
        for response in responses:
            self.assertEqual((response.status_code, response.json()["code"]), (401, "delegated_identity_required"), response.text)
        self.assertEqual(self.everything(), before)



class PlanFirstRoundTests(LocalizationBatches, MarketingWorkflowFixtures):
    """A plan-first round keeps its own command and its own read: no short form, no group confirmation."""
    confirmed = evidence_tests.TestMarketingEvidenceHandoff.confirmed
    evaluated_real_contract = evidence_tests.TestMarketingEvidenceHandoff.evaluated_real_contract

    def test_it_has_no_short_form_and_is_not_confirmed_as_a_group(self):
        app.dependency_overrides[request_tenant_context] = lambda: self.owner
        row = self.evaluated_real_contract()
        image = row["evaluation"]["qualified_asset_version_ids"][0]
        read = self.client.get(f"/api/v1/marketing/rounds/{row['id']}/evidence-handoff").json()["data"]
        self.assertEqual((read["source_accepted"], read["offer_form"], read["offer_form_reason"], read["groups"]),
                         (True, None, None, []))
        self.assertIn(image, [a["asset_version_id"] for a in read["assets"]])
        refused = self.client.post(f"/api/v1/marketing/rounds/{row['id']}/evidence-handoff/group",
                                   headers=self.headers(row["revision"]), json={
                                       "evaluation_id": row["evaluation"]["id"], "asset_version_ids": [image],
                                       "offer": {"sku": "AC-HOME-01", "quantity": 1}, "confirms_tested_context": True})
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "handoff_group_round_required"), refused.text)
        with tenant_session(self.context) as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(m.LibraryEntryRecord).where(
                m.LibraryEntryRecord.workspace_id == self.context.workspace_id,
                m.LibraryEntryRecord.entry_type == "offer")), 0)
