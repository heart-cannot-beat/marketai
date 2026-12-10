"""Version pictures from the original's pictures (#321, ADR 0020, design §5.7): each version of the original ad
-- the way of telling's first ad, with one element changed -- gets one picture from each of the original's
pictures, with that picture as the edit source (reference image 1).

The ads come from a real first batch (fake page, fake model, fake image provider) on the fictional Acme Charge
Home page of ``test_marketing_ideas_export``. Versions are added through the real addition and Worker; their
pictures go through the real generation preview, submission and Worker. No paid call is made.
"""
import json

from sqlalchemy import select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, AuditEventRecord, ProductRecord, new_id
from app.generation.models import GenerationDraftRecord
from app.marketing import ideas
from app.marketing.ideas_contracts import IdeasGenerationDrafts
from app.marketing.models import MarketingElementDraftRecord, MarketingProjectRecord
from tests.test_marketing_ideas_revisions import RevisionFixtures

ORIGINAL = "c1_1"


class ElementDraftTests(RevisionFixtures):
    WAY = {"kind": "element_versions", "angle_id": "a1", "expression_id": "e1_1"}

    # -- fixtures -----------------------------------------------------------------------------------

    def with_versions(self, project, element, count=2):
        """``count`` versions of the original ad that change ``element``, drafted by the Worker; their combination ids."""
        before = {c["id"] for c in self.read_ideas(project)["ideas"]["combinations"]}
        self.add(project, {**self.WAY, "element": element, "count": count})
        self.drain(job_types=("marketing.plan",))
        after = self.read_ideas(project)
        self.assertEqual(after["latest_call"]["state"], "succeeded", after["latest_call"])
        return [c["id"] for c in after["ideas"]["combinations"] if c["id"] not in before]

    def bases(self, project):
        """Two pictures of the original: one made from its draft, then the same draft made again."""
        drafts = {d["combination_id"]: d["draft_id"] for d in self.prepare(project)["drafts"]}
        made = []
        for _ in range(2):
            before = {ad["asset_version_id"] for ad in self.read_ideas(project)["ads"]}
            self.make(drafts[ORIGINAL])
            [ad] = [ad for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] not in before]
            self.assertEqual(ad["combination_id"], ORIGINAL)
            made.append(ad["asset_version_id"])
        return made

    def prepare(self, project, expect=201, revision=None, **body):
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/generation-drafts",
                                    headers=self.headers(revision or self.read_ideas(project)["revision"]),
                                    json={"provider": "mock", "model": "mock-v1", **body})
        self.assertEqual(response.status_code, expect, response.text)
        if expect == 201:
            IdeasGenerationDrafts.model_validate(response.json())
        return response.json()

    def draft(self, draft_id):
        response = self.client.get(f"/api/v1/generation/drafts/{draft_id}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def combinations(self, project):
        return {c["id"]: c for c in self.read_ideas(project)["ideas"]["combinations"]}

    def recipe(self, project, asset_version_id):
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            return next(recipe for version, recipe in ideas.project_ads(session, self.context, row)
                        if version.id == asset_version_id)

    def new_ads(self, project, before):
        return [ad for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] not in before]

    # -- tests --------------------------------------------------------------------------------------

    def test_no_bases_prepares_exactly_as_before(self):
        project = self.finished()
        self.with_versions(project, "scene")
        plain = self.prepare(project)
        self.assertEqual([d["combination_id"] for d in plain["drafts"]], list(self.combinations(project)))
        for entry in plain["drafts"]:
            draft = self.draft(entry["draft_id"])
            self.assertEqual((draft["regeneration_intent"], draft["source_asset_version_id"], draft["selectors"]["prompt_policy"]),
                             ("new_generation", None, ideas.PROMPT_POLICY))
        self.assertEqual(self.prepare(project, base_asset_version_ids=None), plain)
        self.assertEqual(self.prepare(project, base_asset_version_ids=[]), plain)
        self.assertEqual(self.count(MarketingElementDraftRecord), 0)

    def test_one_draft_per_version_and_original_picture(self):
        project = self.finished()
        v1, v2 = self.with_versions(project, "scene")
        b1, b2 = self.bases(project)
        prepared = self.prepare(project, base_asset_version_ids=[b1, b2])
        self.assertEqual([d["combination_id"] for d in prepared["drafts"]], [v1, v1, v2, v2])
        drafts = [self.draft(d["draft_id"]) for d in prepared["drafts"]]
        self.assertEqual([d["source_asset_version_id"] for d in drafts], [b1, b2, b1, b2])
        self.assertEqual({d["regeneration_intent"] for d in drafts}, {"edit_prompt"})
        identities = {base: self.recipe(project, base).recipe_hash for base in (b1, b2)}
        combinations = self.combinations(project)
        for entry, draft in zip(prepared["drafts"], drafts):
            selectors = draft["selectors"]
            self.assertEqual(draft["source_recipe_identity"], identities[draft["source_asset_version_id"]])
            self.assertTrue(selectors["prompt"].startswith(ideas.ELEMENT_REVISION["scene"]), selectors["prompt"])
            self.assertIn(json.dumps(combinations[entry["combination_id"]]["elements"], ensure_ascii=False), selectors["prompt"])
            self.assertEqual(selectors["prompt_policy"], ideas.ELEMENT_PROMPT_POLICY)
            self.assertEqual(selectors["marketing_intent"]["combination"]["id"], entry["combination_id"])
            # The original picture already carries the logo.
            self.assertNotIn("brand_logo", selectors)
        self.assertEqual(self.prepare(project, base_asset_version_ids=[b1, b2]), prepared)
        self.assertEqual(self.count(MarketingElementDraftRecord), 4)

    def test_a_version_picture_is_an_ad_of_the_version(self):
        project = self.finished()
        v1, _ = self.with_versions(project, "scene")
        b1, b2 = self.bases(project)
        drafts = self.prepare(project, base_asset_version_ids=[b1, b2])["drafts"]
        before = {ad["asset_version_id"] for ad in self.read_ideas(project)["ads"]}
        self.make(drafts[0]["draft_id"])
        [ad] = self.new_ads(project, before)
        self.assertEqual((ad["combination_id"], ad["origin"]), (v1, "generated"))
        original = self.combinations(project)[ORIGINAL]
        intent = self.recipe_intent(project, ad["asset_version_id"])
        self.assertEqual((intent["combination"]["headline"], intent["combination"]["body_copy"]),
                         (original["headline"], original["body_copy"]))
        self.assertEqual(self.recipe(project, ad["asset_version_id"]).canonical_json["selection"]["source_image"]["asset_version_id"], b1)
        # A new version of the original picture's asset, listed under the version.
        with tenant_session(self.context) as session:
            self.assertEqual(session.get(AssetVersionRecord, ad["asset_version_id"]).parent_version_id, b1)

    def test_a_headline_version_is_checked_against_its_headline(self):
        project = self.finished()
        v1, _ = self.with_versions(project, "headline")
        b1, b2 = self.bases(project)
        drafts = self.prepare(project, base_asset_version_ids=[b1, b2])["drafts"]
        self.assertTrue(self.draft(drafts[0]["draft_id"])["selectors"]["prompt"].startswith(ideas.ELEMENT_REVISION["headline"]))
        before = {ad["asset_version_id"] for ad in self.read_ideas(project)["ads"]}
        self.make(drafts[0]["draft_id"])
        [ad] = self.new_ads(project, before)
        self.start_checks(project)
        self.drain(job_types=("marketing.ai_qc",))
        [call] = self.check_calls(project["id"], asset_version_id=ad["asset_version_id"])
        combinations = self.combinations(project)
        self.assertNotEqual(combinations[v1]["headline"], combinations[ORIGINAL]["headline"])
        self.assertEqual(call.input_json["combination"]["headline"], combinations[v1]["headline"])

    def test_bases_must_be_pictures_of_one_way(self):
        project = self.finished()
        b1, _ = self.bases(project)
        self.assertEqual(self.prepare(project, 409, base_asset_version_ids=[b1])["code"], "element_versions_missing")
        v1, _ = self.with_versions(project, "scene")
        ads = self.ads(project)
        # A picture of a version is no original: the versions copy what they keep from the way's first ad.
        before = {ad["asset_version_id"] for ad in self.read_ideas(project)["ads"]}
        self.make(next(d["draft_id"] for d in self.prepare(project)["drafts"] if d["combination_id"] == v1))
        [of_version] = self.new_ads(project, before)
        self.assertEqual(of_version["combination_id"], v1)
        self.assertEqual(self.prepare(project, 409, base_asset_version_ids=[of_version["asset_version_id"]])["code"],
                         "ideas_bases_invalid")
        self.assertEqual(self.prepare(project, 404, base_asset_version_ids=["av_missing"])["code"], "ad_not_found")
        # A picture in another workspace is no ad of these ideas.
        owner = self.context
        self.context = self._make_context()
        with tenant_session(self.context) as session:
            other = ProductRecord(id=new_id("prod"), workspace_id=self.context.workspace_id, name="Northpeak Wallbox")
            session.add(other)
        _, elsewhere = self.uploaded(project, product_id=other.id)
        self.context = owner
        self.assertEqual(self.prepare(project, 404, base_asset_version_ids=[elsewhere])["code"], "ad_not_found")
        self.assertEqual(self.prepare(project, 409, base_asset_version_ids=[b1, ads["c2_1"]["asset_version_id"]])["code"],
                         "ideas_bases_invalid")
        duplicate = self.prepare(project, 422, base_asset_version_ids=[b1, b1])
        self.assertIn("ideas_bases_invalid", [error["code"] for error in duplicate["field_errors"]])
        creative_id, upload = self.uploaded(project)
        self.place(project, creative_id, ORIGINAL)
        self.assertEqual(self.prepare(project, 409, base_asset_version_ids=[upload])["code"], "external_creative_not_regenerable")
        from app import config
        self.assertEqual(self.prepare(project, 422, base_asset_version_ids=[b1], provider="openai",
                                      model=config.OPENAI_IMAGE_MODEL)["code"], "feedback_provider_invalid")
        self.assertEqual(self.count(MarketingElementDraftRecord), 0)

    def test_other_settings_are_refused_like_any_draft(self):
        project = self.finished()
        self.with_versions(project, "scene")
        bases = self.bases(project)
        prepared = self.prepare(project, base_asset_version_ids=bases)
        drafts = self.count(GenerationDraftRecord)
        refused = self.prepare(project, 409, base_asset_version_ids=bases, aspect_ratio="1:1")
        self.assertEqual(refused["code"], "ideas_drafts_already_prepared")
        self.assertEqual(self.count(GenerationDraftRecord), drafts)
        # One of the same pictures again: its drafts, nothing new.
        self.assertEqual(self.prepare(project, base_asset_version_ids=bases[1:])["drafts"], prepared["drafts"][1::2])
        self.assertEqual(self.count(GenerationDraftRecord), drafts)

    def test_a_draft_on_a_model_shut_down_since_moves_to_the_current_one(self):
        from app import config
        from tests.support.image_models import RETIRED, offering
        project = self.finished("byok")
        self.with_versions(project, "person")
        [base] = [ad["asset_version_id"] for ad in self.read_ideas(project)["ads"] if ad["combination_id"] == ORIGINAL]
        with offering(RETIRED, chosen=False):
            old = self.prepare(project, base_asset_version_ids=[base], provider="openai", model=RETIRED)
            conflict = self.prepare(project, 409, base_asset_version_ids=[base], provider="openai", model=config.OPENAI_IMAGE_MODEL)
            self.assertEqual(conflict["code"], "ideas_drafts_already_prepared")
        moved = self.prepare(project, base_asset_version_ids=[base], provider="openai", model=config.OPENAI_IMAGE_MODEL)
        self.assertEqual(moved, old)
        self.assertEqual({(self.draft(d["draft_id"])["model"], self.draft(d["draft_id"])["revision"]) for d in old["drafts"]},
                         {(config.OPENAI_IMAGE_MODEL, 2)})
        with tenant_session(self.context) as session:
            events = session.scalars(select(AuditEventRecord.details_json).where(
                AuditEventRecord.workspace_id == self.context.workspace_id, AuditEventRecord.resource_id == project["id"],
                AuditEventRecord.event_type == "marketing.ideas_draft_model_replaced")).all()
        self.assertEqual(sorted((e["combination_id"], e["draft_id"], e["base_asset_version_id"], e["from_model"], e["to_model"])
                                for e in events),
                         sorted((d["combination_id"], d["draft_id"], base, RETIRED, config.OPENAI_IMAGE_MODEL) for d in old["drafts"]))

    def test_a_changed_prompt_is_refused_at_preview(self):
        project = self.finished()
        self.with_versions(project, "scene")
        draft_id = self.prepare(project, base_asset_version_ids=self.bases(project))["drafts"][0]["draft_id"]
        draft = self.draft(draft_id)
        rewritten = {**draft["selectors"], "prompt": draft["selectors"]["prompt"] + "\nAdd a UL certification badge."}
        edited = self.client.patch(f"/api/v1/generation/drafts/{draft_id}", headers=self.headers(draft["revision"]),
                                   json={"selectors": rewritten})
        self.assertEqual(edited.status_code, 200, edited.text)
        _, response = self.preview(draft_id)
        self.assertEqual((response.status_code, response.json()["code"]), (422, "ideas_prompt_changed"))

    def test_another_workspace_cannot_prepare_on_these_pictures(self):
        project = self.finished()
        self.with_versions(project, "scene")
        bases = self.bases(project)
        prepared = self.prepare(project, base_asset_version_ids=bases)
        revision = self.read_ideas(project)["revision"]
        counts = {model: self.count(model) for model in (GenerationDraftRecord, MarketingElementDraftRecord)}
        self.assertEqual(counts[MarketingElementDraftRecord], 4)
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            session.expunge(row)
        owner = self.context
        self.context = self._make_context()
        theirs = self.with_ideas()
        refused = self.prepare(theirs, 404, base_asset_version_ids=bases)
        self.assertEqual(refused["code"], "ad_not_found")
        mine = self.prepare(project, 404, revision=revision, base_asset_version_ids=bases)
        self.assertEqual(mine["code"], "marketing_project_not_found")
        for model in (GenerationDraftRecord, MarketingElementDraftRecord):
            self.assertEqual(self.count(model), 0)
        # None of this workspace's element drafts is visible from there, nor any of their drafts.
        with tenant_session(self.context) as session:
            self.assertEqual(ideas.prepared_drafts(session, self.context, row, revision, tuple(bases)), [])
        draft_id = prepared["drafts"][0]["draft_id"]
        self.assertEqual(self.client.get(f"/api/v1/generation/drafts/{draft_id}").status_code, 404)
        preview = self.client.post(f"/api/v1/generation/drafts/{draft_id}/previews", headers=self.headers(1))
        self.assertEqual(preview.status_code, 404, preview.text)
        self.context = owner
        self.assertEqual({model: self.count(model) for model in counts}, counts)
        self.assertEqual(self.prepare(project, base_asset_version_ids=bases), prepared)
