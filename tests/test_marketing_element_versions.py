"""Version pictures from the original's pictures (#321, ADR 0020, design §5.7): each version of the original ad
-- the way of telling's first ad, with one element changed -- gets one picture from each of the original's
pictures, with that picture as the edit source (reference image 1).

The ads come from a real first batch (fake page, fake model, fake image provider) on the fictional Acme Charge
Home page of ``test_marketing_ideas_export``. Versions are added through the real addition and Worker; their
pictures go through the real generation preview, submission and Worker. No paid call is made.
"""
import json
from copy import deepcopy
from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, AuditEventRecord, ProductRecord, new_id
from app.generation.models import GenerationDraftRecord
from app.marketing import ideas, ladder_rounds
from app.providers.adapter import ProviderCallResult
from app.providers.base import reference_delivery_metadata
from tests.test_marketing_first_batch import FakeImages
from app.marketing.ideas_contracts import IdeasGenerationDrafts
from app.marketing.models import MarketingElementDraftRecord, MarketingProjectRecord
from app.adapters.persistence.models import new_id
from app.marketing.models import MarketingProjectRecord
from tests.test_marketing_ideas_checks import IMAGE_JOBS
from tests.test_marketing_ideas_revisions import RevisionFixtures
from tests.test_marketing_ladder_generation import WaysWon

ORIGINAL = "c1_1"


class DeliveringImages(FakeImages):
    """The fake image provider of a BYOK edit: it reports the reference bytes it received, as the real adapters do.

    It goes on counting from the fake it replaces (``calls``), so no picture it makes has the bytes of one made
    before: an edit whose output equals a picture already in its source's asset is that picture again
    (``paid_execution``), not a new ad, and which edit runs first follows the random ids."""

    def __init__(self, calls=0):
        super().__init__()
        self.calls = calls

    async def execute(self, request):
        made = await super().execute(request)
        return ProviderCallResult(made.output_bytes, made.provider_request_id, False,
                                  reference_delivery_metadata(request.reference_inputs) if request.reference_inputs else {})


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

    def test_pictures_of_words_the_ideas_no_longer_hold_are_refused(self):
        project = self.finished()
        self.with_versions(project, "scene")
        bases = self.bases(project)
        drafts = self.count(GenerationDraftRecord)
        # A redraft keeps the combination ids: the original gets new words, its pictures still show the old ones.
        with tenant_session(self.context) as session:
            row = session.get(MarketingProjectRecord, project["id"])
            doc = deepcopy(row.ideas_json)
            next(c for c in doc["combinations"] if c["id"] == ORIGINAL)["headline"] = "Charge at home overnight"
            row.ideas_json = doc
        self.assertEqual(self.prepare(project, 409, base_asset_version_ids=bases)["code"], "ideas_changed")
        self.assertEqual((self.count(GenerationDraftRecord), self.count(MarketingElementDraftRecord)), (drafts, 0))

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


class ElementVersionsImages(WaysWon):
    def make_element_versions(self, test_id, element="scene", count=2, mode="mock") -> dict:
        """The page's way (F4) from the elements quote to versions of the winning way whose pictures are all made,
        checked and passed: read the quote, add ``count`` versions of ``element`` and let the Worker draft them,
        prepare the drafts at the new ideas revision with the original pictures, submit the draft of each (version,
        original picture) the fresh quote says is missing, start the automatic checks of the new pictures, verify
        them and pass them.

        Returns ``quote`` (read first), ``project``, ``versions`` (the new combination ids), ``bases`` (the original
        pictures), ``new_ads`` (the new pictures' asset version ids by combination id), ``reserved`` (every
        reservation made since the quote, by id, with its maximum), ``image_reserved`` (those up to the pictures)
        and ``checks`` (the checks quote the checks were started with)."""
        quote = self.element_quote(test_id, element=element, count=count)
        self.assertTrue(quote["available"], quote["unavailable_reason"])
        bases = quote["base_asset_version_ids"]
        with tenant_session(self.context) as session:
            ideas_row, _ = ladder_rounds.source(session, self.context, session.get(MarketingProjectRecord, test_id))
            project = {"id": ideas_row.id}
        before = self.read_ideas(project)
        seen_ads = {ad["asset_version_id"] for ad in before["ads"]}
        seen_combinations = {c["id"] for c in before["ideas"]["combinations"]}
        reserved_before = self.reservation_maximums()
        if mode == "byok":  # the fake model answers the drafting with the Controlled Mock's example addition
            self.planning_answers.insert(0, ideas.example_addition)
        if mode == "byok":
            self.images = DeliveringImages(self.images.calls)
        hash_ = self.client.get("/api/v1/marketing/capabilities").json()["paid"]["quote_hash"] if mode == "byok" else ""
        self.add(project, {"kind": "element_versions", "angle_id": quote["claim_id"], "expression_id": quote["expression_id"],
                           "element": element, "count": count}, mode=mode, quote_hash=hash_)
        self.drain(job_types=("marketing.plan",))
        after = self.read_ideas(project)
        self.assertEqual(after["latest_call"]["state"], "succeeded", after["latest_call"])
        versions = [c["id"] for c in after["ideas"]["combinations"] if c["id"] not in seen_combinations]
        self.assertEqual(len(versions), count)
        image = {"provider": "mock", "model": "mock-v1"} if mode == "mock" else {"provider": "openai",
                                                                                 "model": config.OPENAI_IMAGE_MODEL}
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/generation-drafts",
                                    headers=self.headers(after["revision"]),
                                    json={**image, "base_asset_version_ids": bases})
        self.assertEqual(response.status_code, 201, response.text)
        drafts = {}
        for entry in response.json()["drafts"]:
            drafts[(entry["combination_id"], self.client.get(f"/api/v1/generation/drafts/{entry['draft_id']}")
                    .json()["source_asset_version_id"])] = entry["draft_id"]
        self.assertEqual(len(drafts), count * len(bases))
        missing = {(v["combination_id"], base) for v in self.element_quote(test_id, element=element, count=0)["versions"]
                   if v["combination_id"] in versions for base in v["missing_from"]}
        self.assertEqual(missing, set(drafts))
        for key in sorted(missing):
            self.submit(drafts[key])
        self.drain(job_types=IMAGE_JOBS)
        made = [ad for ad in self.read_ideas(project)["ads"] if ad["asset_version_id"] not in seen_ads]
        self.assertEqual(len(made), len(missing))
        reserved_images = self.reservation_maximums()
        checks = self.checks_quote(project, mode)
        self.assertEqual(sorted(checks["asset_version_ids"]), sorted(ad["asset_version_id"] for ad in made))
        self.start_checks(project, mode, quote_hash=checks["quote_hash"])
        self.drain()
        self.verify(project, fact_ids=["f1", "f2", "f3"], ads=sorted({ad["combination_id"] for ad in made}))
        for ad in made:
            response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{ad['asset_version_id']}/qc",
                                        json={"decision": "passed", "reasons": [], "note": ""},
                                        headers={"Idempotency-Key": new_id("k")})
            self.assertEqual(response.status_code, 200, response.text)
        reserved = {key: value for key, value in self.reservation_maximums().items() if key not in reserved_before}
        return {"quote": quote, "project": project, "versions": versions, "bases": bases,
                "new_ads": {version: [ad["asset_version_id"] for ad in made if ad["combination_id"] == version]
                            for version in versions},
                "reserved": reserved, "image_reserved": {k: v for k, v in reserved_images.items() if k not in reserved_before},
                "checks": checks}


class ElementsRoundTests(ElementVersionsImages):
    def elements_round(self, test_id, mode="mock", element="scene") -> dict:
        with self.today(date(2025, 2, 20), mode):
            started = self.start_round(test_id, kind="elements", element=element, start_date="2025-03-01")
        return self.round_row(started["current_round_id"])

    def test_the_elements_round_compares_the_original_and_two_versions(self):
        test, _ = self.ways_won()
        done = self.make_element_versions(test["id"])
        v1, v2 = done["versions"]
        self.assertEqual([len(done["new_ads"][v]) for v in (v1, v2)], [2, 2])
        quote = self.round_quote(test["id"], kind="elements", element="scene", start_date="2025-03-01")
        self.assertTrue(quote["available"], quote["unavailable_reason"])
        subjects = {tuple(s["combination_ids"]): s["asset_version_ids"] for s in quote["subjects"]}
        self.assertEqual(len(subjects), 3)
        self.assertEqual([len(ids) for ids in subjects.values()], [2, 2, 2])
        self.assertEqual(sorted(subjects), sorted([("c1_1",), (v1,), (v2,)]))
        self.assertEqual(subjects[("c1_1",)], done["bases"])
        self.assertEqual(sorted(subjects[(v1,)]), sorted(done["new_ads"][v1]))
        row = self.elements_round(test["id"])
        groups = row["snapshot"]["plan"]["groups"]
        self.assertEqual(sorted(tuple(g["combination_ids"]) for g in groups), sorted([("c1_1",), (v1,), (v2,)]))
        self.assertEqual(len({g["id"] for g in groups}), 3)
        self.assertEqual(len(self.reuse_links(row["id"])), 6)
        group_of = {g["combination_ids"][0]: g["id"] for g in groups}
        played = self.round_result(test["id"], {group_of[v1]: {"purchases": "5"}})
        self.assertEqual(played["state"], "evaluated")
        results = played["evaluation"]["results"]
        by_group = [r["id"] for r in results if r["id"].startswith("group:")]
        self.assertEqual(sorted(by_group), sorted(f"group:{g['id']}" for g in groups))
        self.assertEqual(len(set(by_group)), 3)
        self.assertEqual(len([r for r in results if r["id"].startswith("asset:")]), 6)
        read = self.ladder(test["id"])["rounds"][2]
        self.assertEqual((read["compares"], len(read["groups"]), len({g["id"] for g in read["groups"]})), ("elements", 3, 3))

    def test_a_headline_versions_ad_package_carries_its_headline(self):
        test, _ = self.ways_won()
        done = self.make_element_versions(test["id"], element="headline")
        v1, v2 = done["versions"]
        combinations = {c["id"]: c for c in self.read_ideas(done["project"])["ideas"]["combinations"]}
        original = combinations["c1_1"]
        self.assertEqual(len({combinations[v]["headline"] for v in (v1, v2)} | {original["headline"]}), 3)
        row = self.elements_round(test["id"], element="headline")
        self.assertEqual(len(row["snapshot"]["plan"]["groups"]), 3)
        self.round_result(test["id"], {})
        entries = self.round_row(row["id"])["handoff"]["entries"]
        self.assertEqual(len(entries), 6)
        for entry in entries:
            wanted = combinations[entry["combination_id"]]["headline"]
            self.assertEqual((entry["headline"], entry["body_copy"]), (wanted, original["body_copy"]), entry["combination_id"])
        self.assertEqual({e["combination_id"] for e in entries if e["headline"] == original["headline"]}, {"c1_1"})
        self.assertEqual({e["combination_id"] for e in entries}, {"c1_1", v1, v2})

    def test_each_paid_call_is_reserved_on_its_own(self):
        test, _ = self.ways_won("byok")
        done = self.make_element_versions(test["id"], mode="byok")
        steps = {s["step"]: s for s in done["quote"]["steps"]}
        self.assertEqual((steps["element_versions"]["quantity"], steps["images"]["quantity"]), (1, 4))
        self.assertEqual(len(done["image_reserved"]), 1 + 4)  # the drafting and 4 pictures
        self.assertEqual(len(done["reserved"]), 1 + 4 + len(done["checks"]["asset_version_ids"]))
        self.assertEqual(len(done["checks"]["asset_version_ids"]), 4)
        checks = Decimal(done["checks"]["maximum_cost"])
        total = sum(done["reserved"].values(), Decimal("0"))
        self.assertLessEqual(total, Decimal(done["quote"]["maximum_cost"]))
        self.assertEqual(total, Decimal(steps["element_versions"]["maximum_cost"]) + Decimal(steps["images"]["maximum_cost"]) + checks)

    def test_after_the_pictures_nothing_is_missing(self):
        test, _ = self.ways_won()
        done = self.make_element_versions(test["id"])
        quote = self.element_quote(test["id"], count=0)
        self.assertEqual([(v["combination_id"], v["images"], v["missing"], v["missing_from"]) for v in quote["versions"]],
                         [(v, 2, 0, []) for v in done["versions"]])
        self.assertEqual(quote["base_asset_version_ids"], done["bases"])
        self.assertEqual({s["step"]: s["quantity"] for s in quote["steps"]}["images"], 0)

    def won_evenly(self, test_id, winner) -> dict:
        """The current round played with the group holding ``winner`` adding to cart 20 times a day, the others 4,
        each group spending the same: an ad of a group with fewer ads spends that many times more. Its frozen plan."""
        row = self.round_row(self.ladder(test_id)["current_round_id"])
        groups, links = row["snapshot"]["plan"]["groups"], self.reuse_links(row["id"])
        size = {g["id"]: sum(1 for link in links if link.combination_id in g["combination_ids"]) for g in groups}
        days = {g["id"]: {"adds_to_cart": "20" if winner in g["combination_ids"] else "4",
                          "spend_times": max(size.values()) // size[g["id"]]} for g in groups}
        self.round_result(test_id, days)
        return groups

    def test_a_later_test_keeps_the_original_apart_from_earlier_versions(self):
        """Versions passed in one test wait for a later test's elements round (#334): its claims and ways rounds
        carry the original only. When that way wins, the quote, the version drafts and the elements round all take
        the original as the way's first ad, against the earlier versions."""
        first, _ = self.ways_won()
        done = self.make_element_versions(first["id"])
        v1, v2 = done["versions"]
        self.end_ladder(first["id"])
        test = self.start_ladder(done["project"], start_date="2025-06-01")
        claims = self.round_row(test["current_round_id"])["snapshot"]["plan"]
        self.assertFalse({v1, v2} & {cid for g in claims["groups"] for cid in g["combination_ids"]})
        self.won_evenly(test["id"], ORIGINAL)
        self.start_round(test["id"], start_date="2025-07-01")
        [won] = [g for g in self.won_evenly(test["id"], ORIGINAL) if ORIGINAL in g["combination_ids"]]
        self.assertEqual(won["combination_ids"], [ORIGINAL])
        self.assertEqual(self.ladder(test["id"])["rounds"][1]["result"], "winner")

        quote = self.element_quote(test["id"], count=0)
        self.assertTrue(quote["available"], quote["unavailable_reason"])
        bases = quote["base_asset_version_ids"]
        self.assertEqual(sorted(bases), sorted(done["bases"]))
        self.assertEqual(quote["images_each"], 2)
        self.assertEqual([(v["combination_id"], v["images"], v["missing_from"]) for v in quote["versions"]],
                         [(v1, 2, []), (v2, 2, [])])
        prepared = self.client.post(f"/api/v1/marketing/ideas/{done['project']['id']}/generation-drafts",
                                    headers=self.headers(self.read_ideas(done["project"])["revision"]),
                                    json={"provider": "mock", "model": "mock-v1", "base_asset_version_ids": bases})
        self.assertEqual(prepared.status_code, 201, prepared.text)
        self.assertEqual([d["combination_id"] for d in prepared.json()["drafts"]], [v1, v1, v2, v2])

        answers = {"kind": "elements", "element": "scene", "start_date": "2025-08-01"}
        subjects = {tuple(s["combination_ids"]): s["asset_version_ids"] for s in self.round_quote(test["id"], **answers)["subjects"]}
        self.assertEqual(subjects, {(ORIGINAL,): bases, (v1,): done["new_ads"][v1], (v2,): done["new_ads"][v2]})
        row = self.round_row(self.start_round(test["id"], **answers)["current_round_id"])
        self.assertEqual(sorted(tuple(g["combination_ids"]) for g in row["snapshot"]["plan"]["groups"]),
                         sorted([(ORIGINAL,), (v1,), (v2,)]))
