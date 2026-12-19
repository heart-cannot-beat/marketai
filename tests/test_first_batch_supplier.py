"""Choosing who makes the first batch's images (#366; design §5.9).

The start names a supplier and a model; the batch keeps them until it ends. Everything runs through the real
endpoints and the real Worker loop. Mage answers through a fake transport (``tests.test_mage_image_path.FakeMage``),
the planning and checking models are fakes: nothing reaches the network and nothing is paid.
"""
import json
from decimal import Decimal
from unittest.mock import AsyncMock, patch

import httpx
from sqlalchemy import select, update

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import GenerationRunRecord, JobRecord, ProductIntakeRecord
from app.entitlements.cost_models import SpendReservationRecord
from app.entitlements.credential_admin import CredentialAdmin
from app.entitlements.credential_protector import CredentialProtector
from app.generation.models import GenerationRecipeSnapshotRecord, RunItemRecord
from app.marketing import first_batch
from app.marketing.models import MarketingFirstBatchRecord, MarketingGenerationLinkRecord
from app.platform.tenancy import TenantContext
from app.providers.mage import MODELS
from tests.support.queue_hygiene import cancel_workspace_jobs
from tests.test_mage_image_path import BASE, FakeMage, answer, completed, failed, mage_body
from tests.test_marketing_first_batch import EXAMPLE, FakeImages, FirstBatchFixtures, check_report

#: This deployment's prices: OpenAI's default model and every Mage model, Mage dearer.
PRICES = {"openai": {config.OPENAI_IMAGE_MODEL: {"1K": "0.05"}}, "mage": {model: {"1K": "0.12"} for model in MODELS}}


class SupplierFixtures(FirstBatchFixtures):
    """A Workspace with an OpenAI key (reading, drafting and checks run on it) and prices for OpenAI and Mage."""

    def setUp(self):
        super().setUp()
        self.byok()
        self.prices(PRICES)

    def prices(self, table):
        patcher = patch.object(config, "GENERATION_MAX_COSTS_JSON", json.dumps(table))
        patcher.start()
        self.addCleanup(patcher.stop)

    def bind(self, provider="mage", ctx=None):
        ctx = ctx or self.context
        with tenant_session(ctx) as session:
            admin = CredentialAdmin(CredentialProtector.local_only())
            credential = admin.create(session, self.owner_ctx(ctx), credential_key=f"{provider}-key", provider=provider,
                                      plaintext=b"fixture-mage-key")
            admin.bind(session, self.owner_ctx(ctx), binding_scope="generation", provider=provider,
                       credential_version_id=credential.credential_version_id)

    def quote_with(self, mode="byok", expect=200, **choice):
        query = "".join(f"&{name}={value}" for name, value in choice.items())
        response = self.client.get(f"/api/v1/marketing/first-batch-quote?execution_mode={mode}{query}")
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def start_with(self, mode="byok", expect=201, **choice):
        """Start with the choice, confirming the quote for that same choice."""
        quoted = self.quote_with(mode, **choice)
        return self.start(mode, quote_hash=quoted["quote_hash"], expect=expect, **choice)

    def run_suppliers(self):
        """The supplier and model each generation run of this Workspace froze in its recipe."""
        with tenant_session(self.context) as session:
            rows = session.execute(
                select(GenerationRecipeSnapshotRecord.canonical_json["provider"].as_string(),
                       GenerationRecipeSnapshotRecord.canonical_json["model"].as_string())
                .join(GenerationRunRecord, (GenerationRunRecord.recipe_snapshot_id == GenerationRecipeSnapshotRecord.id)
                      & (GenerationRunRecord.workspace_id == self.context.workspace_id))
                .where(GenerationRecipeSnapshotRecord.workspace_id == self.context.workspace_id)).all()
        return sorted(tuple(row) for row in rows)

    def items(self):
        with tenant_session(self.context) as session:
            rows = session.scalars(select(RunItemRecord).where(RunItemRecord.workspace_id == self.context.workspace_id)
                                   .order_by(RunItemRecord.created_at, RunItemRecord.id)).all()
            for row in rows:
                session.expunge(row)
            return rows

    def reservation_states(self, item_id):
        with tenant_session(self.context) as session:
            return [r.state for r in session.scalars(select(SpendReservationRecord).where(
                SpendReservationRecord.workspace_id == self.context.workspace_id,
                SpendReservationRecord.run_item_id == item_id).order_by(SpendReservationRecord.created_at)).all()]

    def look_again_now(self):
        """Let every image waiting on its platform (or for a place on it) be looked at again at once."""
        with tenant_session(self.context) as session:
            session.execute(update(JobRecord).where(
                JobRecord.workspace_id == self.context.workspace_id,
                JobRecord.error_code.in_(("waiting_on_provider", "waiting_for_platform_slot")))
                .values(next_attempt_at=None))

    def settle(self, rounds=6):
        """Drain, letting the images that wait on Mage be collected, until nothing waits."""
        for _ in range(rounds):
            self.drain()
            with tenant_session(self.context) as session:
                waiting = session.scalar(select(JobRecord.id).where(
                    JobRecord.workspace_id == self.context.workspace_id, JobRecord.state == "retry_wait",
                    JobRecord.error_code.in_(("waiting_on_provider", "waiting_for_platform_slot"))).limit(1))
            if waiting is None:
                return
            self.look_again_now()
        self.fail("images were still waiting on the platform")


class FirstBatchChoiceQuoteTests(SupplierFixtures):
    def test_the_quote_is_priced_by_the_chosen_supplier(self):
        self.bind("mage")
        default = self.quote("byok")
        quoted = self.quote_with(image_provider="mage")
        self.assertTrue(quoted["available"], quoted)
        self.assertEqual((quoted["image_provider"], quoted["image_model"]), ("mage", "mango-v4"))
        images = next(step for step in quoted["steps"] if step["step"] == "images")
        self.assertEqual((images["quantity"], Decimal(images["unit_maximum"]), Decimal(images["maximum_cost"])),
                         (6, Decimal("0.12"), Decimal("0.72")))
        # Only the images differ: 6 x (0.12 - 0.05) more than with the default supplier.
        self.assertEqual(Decimal(quoted["maximum_cost"]) - Decimal(default["maximum_cost"]), Decimal("0.42"))
        self.assertNotEqual(quoted["quote_hash"], default["quote_hash"])
        # Another model of the same supplier is a choice of its own.
        other = self.quote_with(image_provider="mage", image_model="seedream-5.5")
        self.assertEqual((other["available"], other["image_model"]), (True, "seedream-5.5"))
        self.assertNotEqual(other["quote_hash"], quoted["quote_hash"])

    def test_naming_no_supplier_is_the_quote_as_before(self):
        self.bind("mage")
        default = self.quote("byok")
        self.assertEqual((default["image_provider"], default["image_model"]), ("openai", config.OPENAI_IMAGE_MODEL))
        # Naming the default is the same quote, to the hash.
        self.assertEqual(self.quote_with(image_provider="openai"), default)
        self.assertEqual(self.quote_with(image_provider="openai", image_model=config.OPENAI_IMAGE_MODEL), default)

    def test_a_chosen_supplier_without_a_key_cannot_start(self):
        quoted = self.quote_with(image_provider="mage")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"], quoted["maximum_cost"]),
                         (False, "image_key_required", "0"))
        self.assertEqual((quoted["image_provider"], quoted["image_model"]), ("mage", "mango-v4"))
        refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=409, image_provider="mage")
        self.assertEqual((refused["code"], refused["params"]), ("first_batch_unavailable", {"reason": "image_key_required"}))
        self.assertEqual((self.count(MarketingFirstBatchRecord), self.count(ProductIntakeRecord)), (0, 0))
        # The default supplier still starts.
        self.assertTrue(self.quote("byok")["available"])

    def test_a_chosen_supplier_without_a_price_cannot_start(self):
        self.bind("mage")
        self.prices({"openai": PRICES["openai"]})
        quoted = self.quote_with(image_provider="mage")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"]), (False, "price_unavailable"))
        refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=409, image_provider="mage")
        self.assertEqual((refused["code"], refused["params"]), ("first_batch_unavailable", {"reason": "price_unavailable"}))
        self.assertEqual(self.count(MarketingFirstBatchRecord), 0)

    def test_a_model_the_supplier_does_not_have_cannot_start(self):
        self.bind("mage")
        quoted = self.quote_with(image_provider="mage", image_model="not-a-mage-model")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"]), (False, "model_unavailable"))
        refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=409, image_provider="mage",
                             image_model="not-a-mage-model")
        self.assertEqual(refused["params"], {"reason": "model_unavailable"})
        self.assertEqual(self.count(MarketingFirstBatchRecord), 0)

    def test_the_example_supplier_and_real_suppliers_do_not_mix(self):
        self.bind("mage")
        # Controlled Mock never mixes with real evidence: neither side takes the other's supplier.
        real = self.quote_with("byok", image_provider="mock")
        self.assertEqual((real["available"], real["unavailable_reason"]), (False, "provider_unavailable"))
        example = self.quote_with("mock", image_provider="mage")
        self.assertEqual((example["available"], example["unavailable_reason"]), (False, "provider_unavailable"))
        refused = self.start("mock", quote_hash=example["quote_hash"], expect=409, image_provider="mage")
        self.assertEqual(refused["params"], {"reason": "provider_unavailable"})
        # A supplier that is not ours is not a request we read at all.
        self.quote_with(image_provider="northpeak", expect=422)
        self.start("byok", quote_hash="0" * 64, expect=422, image_provider="northpeak")
        self.assertEqual(self.count(MarketingFirstBatchRecord), 0)

    def test_the_openai_key_is_still_asked_for_first(self):
        # Reading, drafting and checks run on the OpenAI key whoever makes the images.
        mine = self.context
        self.context = self._make_context()
        self.addCleanup(cancel_workspace_jobs, self.context.workspace_id)
        self.bind("mage")
        quoted = self.quote_with(image_provider="mage")
        self.assertEqual((quoted["available"], quoted["unavailable_reason"]), (False, "openai_key_required"))
        self.context = mine


class FirstBatchChoiceTenantTests(SupplierFixtures):
    def test_another_workspaces_key_is_never_used(self):
        self.bind("mage")
        self.assertTrue(self.quote_with(image_provider="mage")["available"])
        mine = self.context
        self.context = self._make_context()
        self.addCleanup(cancel_workspace_jobs, self.context.workspace_id)
        self.paid_setup()  # its own OpenAI key and spend limit, and no Mage key
        theirs = self.quote_with(image_provider="mage")
        self.assertEqual((theirs["available"], theirs["unavailable_reason"]), (False, "image_key_required"))
        refused = self.start("byok", quote_hash=theirs["quote_hash"], expect=409, image_provider="mage")
        self.assertEqual(refused["params"], {"reason": "image_key_required"})
        self.assertEqual(self.count(MarketingFirstBatchRecord), 0)
        self.context = mine

    def test_only_workspace_members_may_quote_or_start_with_a_supplier(self):
        self.bind("mage")
        mine = self.context
        quoted = self.quote_with(image_provider="mage")
        self.context = TenantContext(workspace_id=mine.workspace_id, role="system", executor="system:worker",
                                     request_id="test-req", trace_id="trace-test")
        self.assertEqual(self.quote_with(image_provider="mage", expect=403)["code"], "first_batch_forbidden")
        refused = self.start("byok", quote_hash=quoted["quote_hash"], expect=403, image_provider="mage")
        self.assertEqual(refused["code"], "first_batch_forbidden")
        self.context = mine
        self.assertEqual(self.count(MarketingFirstBatchRecord), 0)

    def test_a_member_chooses_among_the_keys_the_owner_bound_and_cannot_bind_one(self):
        import base64
        member = self._make_context(self.context.workspace_id, role="member", actor="member_b")
        owner = self.context
        self.context = member
        # Binding a supplier's key is the Owner's: a Member's attempt is refused, and the choice stays closed.
        plaintext = base64.b64encode(b"fixture-mage-key").decode()
        created = self.client.post("/api/v1/credentials", json={"credential_key": "mage_member_key", "provider": "mage",
                                                                "plaintext_b64": plaintext})
        self.assertEqual(created.status_code, 403, created.text)
        self.assertEqual(self.quote_with(image_provider="mage")["unavailable_reason"], "image_key_required")
        # Once the Owner bound it, the Member may start with it.
        self.bind("mage", ctx=owner)
        self.assertTrue(self.quote_with(image_provider="mage")["available"])
        self.context = owner


class FirstBatchChoiceStartTests(SupplierFixtures):
    def setUp(self):
        super().setUp()
        self.bind("mage")
        self.mage = FakeMage()
        self.mage.status(completed())
        self.images = self.mage.provider

    def test_the_batch_is_made_with_the_chosen_supplier(self):
        batch = self.start_with(image_provider="mage")
        self.assertEqual((batch["image_provider"], batch["image_model"]), ("mage", "mango-v4"))
        self.settle()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual((done["image_provider"], done["image_model"]), ("mage", "mango-v4"))
        # Every image was made by the chosen supplier, each sent once.
        self.assertEqual(self.run_suppliers(), [("mage", "mango-v4")] * 6)
        self.assertEqual(len(self.mage.generate_calls()), 6)
        project = self.read_ideas({"id": done["project_id"]})
        self.assertEqual((len(project["ads"]), project["pending"]), (6, []))
        # Reserved at the supplier's price, within what the start confirmed.
        steps = {step["step"]: step for step in self.record(batch["id"]).progress_json["steps"]}
        self.assertEqual(Decimal(steps["images"]["maximum"]), Decimal("0.72"))
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))

    def test_a_start_without_a_choice_is_made_with_the_default_as_before(self):
        self.images = FakeImages()
        batch = self.start("byok")
        self.drain()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(self.run_suppliers(), [("openai", config.OPENAI_IMAGE_MODEL)] * 6)
        self.assertEqual(self.mage.calls, [])

    def test_the_quote_of_another_choice_does_not_confirm_this_one(self):
        default = self.quote("byok")
        refused = self.start("byok", quote_hash=default["quote_hash"], expect=409, image_provider="mage")
        self.assertEqual(refused["code"], "first_batch_quote_changed")
        self.assertEqual(self.count(MarketingFirstBatchRecord), 0)

    def test_the_same_link_with_another_supplier_is_another_batch(self):
        with_mage = self.start_with(image_provider="mage")
        # The same choice again is the same start; so is a start that names no supplier.
        self.assertEqual(self.start_with(image_provider="mage", expect=201)["id"], with_mage["id"])
        self.assertEqual(self.start_with(image_provider="mage", image_model="mango-v4")["id"], with_mage["id"])
        self.assertEqual(self.start("byok")["id"], with_mage["id"])
        # Another supplier, or another model of the same one, is another batch of the same link.
        with_openai = self.start_with(image_provider="openai")
        self.assertNotEqual(with_openai["id"], with_mage["id"])
        self.assertEqual((with_openai["image_provider"], with_openai["image_model"]),
                         ("openai", config.OPENAI_IMAGE_MODEL))
        other_model = self.start_with(image_provider="mage", image_model="seedream-5.5")
        self.assertNotIn(other_model["id"], (with_mage["id"], with_openai["id"]))
        # Each choice still finds its own batch, not only the newest one.
        self.assertEqual(self.start_with(image_provider="mage")["id"], with_mage["id"])
        self.assertEqual(self.start_with(image_provider="openai")["id"], with_openai["id"])
        self.assertEqual(self.count(MarketingFirstBatchRecord), 3)


# --------------------------------------------------------------------------- failed images (#366)


def handle_in(*ads):
    """Ideas in which these ads (by position) name an account with "@" in their picture brief, which Mage refuses."""
    def draft(inputs):
        drafted = EXAMPLE(inputs)
        for n in ads:
            drafted["combinations"][n]["visual_brief"] = (
                "Show the charger as on the feed of @acmecharge, without unsupported claims.")
        return drafted
    return draft


class ManyMage(FakeMage):
    """Mage answering each accepted image under its own request id. By the order they were accepted: ``failing``
    ones are answered "failed" after acceptance, ``hold`` ones stay in progress; the others are ready at once."""

    def __init__(self, failing=(), hold=(), **routes):
        super().__init__(**routes)
        self.failing, self.hold = set(failing), set(hold)
        self.accepted = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "POST" and path.endswith("/generate"):
            # Every model's address answers the way this double is set, accepting or refusing.
            self.calls.append(request)
            return self.routes[("POST", f"{BASE}/mango/generate")](request)
        if request.method == "GET" and path.endswith("/status"):
            self.calls.append(request)
            rid = path.split("/")[-2]
            n = int(rid.rsplit("-", 1)[1])
            if n in self.hold:
                return httpx.Response(200, json=self._body(rid))
            if n in self.failing:
                return httpx.Response(200, json={**failed({"mode": "gems", "gems_charged": 0}), "request_id": rid})
            return httpx.Response(200, json={**completed(), "request_id": rid})
        return super().__call__(request)

    def _body(self, rid):
        return mage_body(request_id=rid, status_url=f"{BASE}/requests/{rid}/status")

    def _accept(self, request):
        self.accepted += 1
        return httpx.Response(202, json=self._body(f"fixture-{self.accepted}"))

    def accepting(self):
        """Take every job from now on (the default); ``refusing`` is the other way."""
        self.routes[("POST", f"{BASE}/mango/generate")] = self._accept
        return self

    def refusing(self, status, error):
        self.routes[("POST", f"{BASE}/mango/generate")] = answer(status, {"error": error})
        return self


class FirstBatchFailedImageTests(SupplierFixtures):
    """One image failing does not stop the batch, whoever makes the images (#366)."""

    def setUp(self):
        super().setUp()
        self.bind("mage")
        self.mage = ManyMage().accepting()
        self.images = self.mage.provider

    def ideas_of(self, batch):
        return self.read_ideas({"id": batch["project_id"]})

    def prepare(self, project_id, provider, model, **body):
        project = self.read_ideas({"id": project_id})
        return self.client.post(f"/api/v1/marketing/ideas/{project_id}/generation-drafts",
                                headers=self.headers(project["revision"]), json={"provider": provider, "model": model, **body})

    def redo(self, project_id, combination_id, provider, model):
        """The ideas page's "make it again": this ad's draft with these image settings, then its preview."""
        prepared = self.prepare(project_id, provider, model, combination_id=combination_id)
        self.assertEqual(prepared.status_code, 201, prepared.text)
        draft_id = next(d["draft_id"] for d in prepared.json()["drafts"] if d["combination_id"] == combination_id)
        draft = self.client.get(f"/api/v1/generation/drafts/{draft_id}").json()
        preview = self.client.post(f"/api/v1/generation/drafts/{draft_id}/previews", headers=self.headers(draft["revision"]))
        return draft, preview

    def redone(self, project_id, combination_id, provider, model):
        draft, preview = self.redo(project_id, combination_id, provider, model)
        self.assertEqual(preview.status_code, 201, preview.text)
        run = self.client.post("/api/v1/generation/runs", headers=self.headers(draft["revision"]),
                               json={"preview_id": preview.json()["id"], "preview_hash": preview.json()["preview_hash"]})
        self.assertEqual(run.status_code, 202, run.text)
        self.settle()

    def test_an_image_that_was_never_sent_does_not_stop_the_batch(self):
        self.planning_answers = [handle_in(0)]
        batch = self.start_with(image_provider="mage")
        self.settle()
        done = self.batch(batch["id"])
        self.assertEqual((done["state"], done["attention"]), ("done", None))
        items = self.items()
        self.assertEqual(sorted(item.state for item in items), ["failed"] + ["succeeded"] * 5)
        refused = next(item for item in items if item.state == "failed")
        # "Not sent": Mage's adapter refused it before any request, so nothing was charged and nothing is held.
        self.assertEqual(refused.error_summary, "provider_rejected: mage_handle_in_prompt")
        self.assertEqual(self.reservation_states(refused.id), ["released"])
        self.assertEqual(len(self.mage.generate_calls()), 5)
        project = self.ideas_of(done)
        self.assertEqual(len(project["ads"]), 5)
        self.assertEqual([(p["combination_id"], p["state"]) for p in project["pending"]], [("c1_1", "failed")])
        # The five that came out were checked as usual.
        steps = [step["step"] for step in self.record(batch["id"]).progress_json["steps"]]
        self.assertEqual((steps.count("images"), steps.count("checks")), (1, 1))
        # After the batch it is made again from the ideas page. With the same supplier the preview says why not...
        _, preview = self.redo(done["project_id"], "c1_1", "mage", "mango-v4")
        self.assertEqual((preview.status_code, preview.json()["code"], preview.json()["params"]),
                         (422, "prompt_handle_not_supported", {"handle": "@acmecharge"}))
        # ...and with another supplier it comes out.
        self.images = FakeImages()
        self.redone(done["project_id"], "c1_1", "openai", config.OPENAI_IMAGE_MODEL)
        project = self.ideas_of(done)
        self.assertEqual((len(project["ads"]), project["pending"]), (6, []))
        self.assertEqual(len(self.mage.generate_calls()), 5, "the refused image was never sent to Mage")
        self.assertEqual(self.run_suppliers(), [("mage", "mango-v4")] * 6 + [("openai", config.OPENAI_IMAGE_MODEL)])

    def test_only_an_ad_that_was_not_made_takes_other_image_settings(self):
        self.planning_answers = [handle_in(0)]
        batch = self.start_with(image_provider="mage")
        self.settle()
        done = self.batch(batch["id"])
        project_id = done["project_id"]
        other = ("openai", config.OPENAI_IMAGE_MODEL)
        # An ad that has its image keeps the draft it was made from: other settings are refused, as before.
        made = self.prepare(project_id, *other, combination_id="c1_2")
        self.assertEqual((made.status_code, made.json()["code"]), (409, "ideas_drafts_already_prepared"))
        # A request that names no ad is for all of them, as before: refused while any draft has other settings.
        everyone = self.prepare(project_id, *other)
        self.assertEqual((everyone.status_code, everyone.json()["code"]), (409, "ideas_drafts_already_prepared"))
        # An ad the ideas do not hold.
        unknown = self.prepare(project_id, *other, combination_id="c9_9")
        self.assertEqual((unknown.status_code, unknown.json()["code"]), (404, "combination_not_found"))
        # Controlled Mock never takes a real supplier's place.
        example = self.prepare(project_id, "mock", "mock-v1", combination_id="c1_1")
        self.assertEqual((example.status_code, example.json()["code"]), (409, "ideas_drafts_already_prepared"))
        # The ad that was not made takes the new settings; the other ads' drafts stay on the batch's supplier.
        before = {d["combination_id"]: d["draft_id"] for d in self.prepare(project_id, "mage", "mango-v4").json()["drafts"]}
        taken = self.prepare(project_id, *other, combination_id="c1_1")
        self.assertEqual(taken.status_code, 201, taken.text)
        self.assertEqual({d["combination_id"]: d["draft_id"] for d in taken.json()["drafts"]}, before)
        suppliers = {cid: self.client.get(f"/api/v1/generation/drafts/{draft_id}").json()["provider"]
                     for cid, draft_id in before.items()}
        self.assertEqual(suppliers, {**{cid: "mage" for cid in before}, "c1_1": "openai"})
        # Each ad still finds its own draft afterwards: no settings fit them all, and none has to.
        self.assertEqual(self.prepare(project_id, "mage", "mango-v4", combination_id="c1_2").status_code, 201)
        self.assertEqual(self.prepare(project_id, *other, combination_id="c1_1").status_code, 201)

    def test_a_stopped_batch_keeps_its_supplier_for_its_own_images(self):
        # Nothing came out: the batch stopped and will make the images again itself, with what it started with.
        self.mage.refusing(402, {"code": "payment_required", "message": "pay first"})
        batch = self.start_with(image_provider="mage")
        self.settle()
        stopped = self.batch(batch["id"])
        self.assertEqual(stopped["attention"]["step"], "images")
        elsewhere = self.prepare(stopped["project_id"], "openai", config.OPENAI_IMAGE_MODEL, combination_id="c1_1")
        self.assertEqual((elsewhere.status_code, elsewhere.json()["code"]), (409, "ideas_drafts_already_prepared"))

    def test_an_image_the_platform_failed_after_accepting_does_not_stop_the_batch(self):
        self.mage.failing = {2}
        batch = self.start_with(image_provider="mage")
        self.settle()
        done = self.batch(batch["id"])
        self.assertEqual((done["state"], done["attention"]), ("done", None))
        items = self.items()
        self.assertEqual(sorted(item.state for item in items), ["failed"] + ["succeeded"] * 5)
        failed_item = next(item for item in items if item.state == "failed")
        self.assertEqual(failed_item.error_summary, "provider_reported_failure: mage_generation_failed")
        self.assertEqual(len(self.mage.generate_calls()), 6)
        project = self.ideas_of(done)
        self.assertEqual(len(project["ads"]), 5)
        self.assertEqual([p["state"] for p in project["pending"]], ["failed"])
        missing = project["pending"][0]["combination_id"]
        self.assertLessEqual(Decimal(done["reserved_total"]), Decimal(done["confirmed_max_cost"]))
        # After the batch the image is made again from the ideas page: a new image, with a request of its own.
        self.mage.failing = set()
        self.redone(done["project_id"], missing, "mage", "mango-v4")
        project = self.ideas_of(done)
        self.assertEqual((len(project["ads"]), project["pending"]), (6, []))
        self.assertEqual(len(self.mage.generate_calls()), 7)
        keys = [call.headers["Idempotency-Key"] for call in self.mage.generate_calls()]
        self.assertEqual(len(set(keys)), 7, "no image was ever submitted twice")

    def test_every_image_refused_for_its_own_text_ends_the_batch_without_stopping(self):
        self.planning_answers = [handle_in(0, 1, 2, 3, 4, 5)]
        batch = self.start_with(image_provider="mage")
        self.settle()
        done = self.batch(batch["id"])
        # Making them again with Mage would be refused the same way, and a batch never changes supplier: it ends,
        # and the ads are made with another supplier from the ideas page.
        self.assertEqual((done["state"], done["attention"]), ("done", None))
        self.assertEqual({item.error_summary for item in self.items()}, {"provider_rejected: mage_handle_in_prompt"})
        self.assertEqual(self.mage.calls, [])
        project = self.ideas_of(done)
        self.assertEqual((len(project["ads"]), sorted(p["state"] for p in project["pending"])), (0, ["failed"] * 6))
        self.assertNotIn("checks", [step["step"] for step in self.record(batch["id"]).progress_json["steps"]])

    def test_no_image_at_all_still_stops_and_is_continued_with_the_supplier_it_started_with(self):
        # Mage's API is closed until the account has paid once (#365): every image is refused, nothing is made.
        self.mage.refusing(402, {"code": "payment_required", "message": "pay first"})
        batch = self.start_with(image_provider="mage")
        self.settle()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                         ("needs_attention", "step_failed", "images"))
        self.assertEqual(stopped["attention"]["code"], "mage_payment_required")
        self.assertEqual(len(stopped["attention"]["combination_ids"]), 6)
        offer = stopped["resume"]
        self.assertIsNotNone(offer)
        # Continuing is priced at the supplier the batch started with.
        self.assertEqual(Decimal(offer["maximum_cost"]),
                         Decimal(stopped["reserved_total"]) + Decimal("0.12") * 6 + Decimal("0.05") * 6)
        self.mage.accepting()
        self.resume(stopped)
        self.settle()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual((done["image_provider"], done["image_model"]), ("mage", "mango-v4"))
        self.assertEqual(self.run_suppliers(), [("mage", "mango-v4")] * 12)
        project = self.ideas_of(done)
        self.assertEqual((len(project["ads"]), project["pending"]), (6, []))

    def test_a_model_withdrawn_while_stopped_is_replaced_within_the_same_supplier(self):
        """A batch never moves to another supplier on its own: when Mage stops offering the model the batch
        started with, the rest is made with Mage's default model, not with the deployment's OpenAI default."""
        from app.providers.mage import MageProvider
        self.mage.refusing(402, {"code": "payment_required", "message": "pay first"})
        batch = self.start_with(image_provider="mage", image_model="seedream-5.5")
        self.settle()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["attention"]["step"], stopped["image_model"]), ("images", "seedream-5.5"))
        self.mage.accepting()
        with patch.object(MageProvider, "models", [m for m in MageProvider.models if m != "seedream-5.5"]):
            self.resume(self.batch(batch["id"]))
            self.settle()
            done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual((done["image_provider"], done["image_model"]), ("mage", MageProvider.default_model))
        # Every run is Mage's: six refused on the withdrawn model, six made on its default one.
        self.assertEqual(self.run_suppliers(), sorted([("mage", "seedream-5.5")] * 6 + [("mage", "mango-v4")] * 6))

    def test_a_stop_for_no_image_names_only_the_images_trying_again_can_make(self):
        # Five refused by the platform, one never sent for its own text: the stop is about the five.
        self.planning_answers = [handle_in(0)]
        self.mage.refusing(402, {"code": "payment_required", "message": "pay first"})
        batch = self.start_with(image_provider="mage")
        self.settle()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["attention"]["reason"], stopped["attention"]["code"]),
                         ("step_failed", "mage_payment_required"))
        self.assertEqual(len(stopped["attention"]["combination_ids"]), 5)
        self.assertNotIn("c1_1", stopped["attention"]["combination_ids"])
        self.mage.accepting()
        self.resume(stopped)
        self.settle()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        # Five made again; the one with "@" was not sent this time either.
        self.assertEqual(len(self.mage.generate_calls()), 5 + 5)
        self.assertEqual(self.run_suppliers(), [("mage", "mango-v4")] * 11)
        project = self.ideas_of(done)
        self.assertEqual((len(project["ads"]), [p["combination_id"] for p in project["pending"]]), (5, ["c1_1"]))

    def test_continuing_from_a_later_stop_does_not_make_a_failed_image_again(self):
        self.mage.failing = {2}
        # The checking model's first answer is unusable: the batch stops at the checks, five images made, one failed.
        answers = iter([{"summary": "Everything passes", "findings": []}])
        self.qc_complete = AsyncMock(side_effect=lambda provider, model, credential, inputs, images:
                                     next(answers, None) or check_report(inputs))
        batch = self.start_with(image_provider="mage")
        self.settle()
        stopped = self.batch(batch["id"])
        self.assertEqual((stopped["state"], stopped["attention"]["reason"], stopped["attention"]["step"]),
                         ("needs_attention", "step_failed", "checks"), stopped["attention"])
        runs_before = self.runs()
        self.resume(stopped)
        self.settle()
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(self.runs(), runs_before, "continuing from the checks made no image again")
        self.assertEqual(len(self.mage.generate_calls()), 6)
        self.assertEqual(len(self.ideas_of(done)["ads"]), 5)


class FirstBatchPlatformLimitTests(SupplierFixtures):
    """A platform that takes only so many images at once (#366): the batch's other images wait their turn."""

    def setUp(self):
        super().setUp()
        self.bind("mage")
        self.mage = ManyMage().accepting()
        self.images = self.mage.provider

    def waiting_for_a_place(self):
        with tenant_session(self.context) as session:
            return len(session.scalars(select(JobRecord.id).where(
                JobRecord.workspace_id == self.context.workspace_id, JobRecord.state == "retry_wait",
                JobRecord.error_code == "waiting_for_platform_slot")).all())

    def test_the_batch_sends_no_more_images_at_once_than_the_platform_takes(self):
        from app.providers.mage import MageProvider
        self.mage.hold = {1, 2, 3, 4, 5, 6}
        with patch.object(MageProvider, "max_in_flight", 2):
            batch = self.start_with(image_provider="mage")
            self.drain()
            # Two are with Mage; the other four were not started and wait for a place. Nothing stopped.
            waiting = self.batch(batch["id"])
            self.assertEqual((waiting["state"], waiting["needs_attention"]), ("generating", False))
            self.assertEqual(sorted(item.state for item in self.items()), ["pending"] * 4 + ["running"] * 2)
            self.assertEqual((len(self.mage.generate_calls()), self.waiting_for_a_place()), (2, 4))
            # Looking again while Mage still holds both changes nothing: no third image is sent.
            self.look_again_now()
            self.drain()
            self.assertEqual((len(self.mage.generate_calls()), self.waiting_for_a_place()), (2, 4))
            self.assertEqual(self.batch(batch["id"])["state"], "generating")
            # Mage delivers: each place that frees is taken by a waiting image, until all six are made.
            self.mage.hold = set()
            self.settle(rounds=12)
        done = self.batch(batch["id"])
        self.assertEqual(done["state"], "done", done["attention"])
        self.assertEqual(sorted(item.state for item in self.items()), ["succeeded"] * 6)
        keys = [call.headers["Idempotency-Key"] for call in self.mage.generate_calls()]
        self.assertEqual((len(keys), len(set(keys))), (6, 6), "each image was submitted exactly once")
        self.assertEqual(self.waiting_for_a_place(), 0)
