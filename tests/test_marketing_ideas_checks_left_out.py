"""What "check N images" leaves out: images nobody can use any more.

A check the user pays for has to lead to something. An image the user rejected, one that has to be made again and one
its own generation stopped are not in the quote for every image; the check of one image, asked for by name, is as it was.
The ads and their facts are those of ``tests.test_marketing_ideas_export``: claim 1 cites f1, claim 2 f2, claim 3 f3.
"""
from decimal import Decimal
from unittest.mock import AsyncMock, patch

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, new_id
from app.generation.models import RunItemRecord
from app.marketing import ideas, ideas_checks, ladder_generation
from tests.test_marketing_first_batch import check_report
from tests.test_marketing_ideas_export import ADS_OF, IdeasExportFixtures

NOTHING = (False, "nothing_to_check", 0, Decimal("0"), [])


class LeftOutFixtures(IdeasExportFixtures):
    def ladder(self, on=True):
        patcher = patch.object(config, "TEST_LADDER_ENABLED", on)
        patcher.start()
        self.addCleanup(patcher.stop)

    def ids(self, project, *combination_ids):
        ads = self.ads(project)
        return sorted(ads[combination_id]["asset_version_id"] for combination_id in combination_ids)

    def mark(self, project, combination_id, decision="rejected"):
        [asset_version_id] = self.ids(project, combination_id)
        response = self.client.post(f"/api/v1/marketing/ideas/{project['id']}/ads/{asset_version_id}/qc",
                                    json={"decision": decision, "reasons": ["unusable"] if decision == "rejected" else [],
                                          "note": ""}, headers={"Idempotency-Key": new_id("key")})
        self.assertEqual(response.status_code, 200, response.text)

    def block(self, project, combination_id):
        """The image's own generation check stopped it."""
        [asset_version_id] = self.ids(project, combination_id)
        with tenant_session(self.context) as session:
            version = session.get(AssetVersionRecord, asset_version_id)
            session.get(RunItemRecord, version.producing_run_item_id).state = "failed"

    def change_fact(self, project, fact_id):
        self.edit_facts(project, self.set_fact(fact_id, statement=f"Fact {fact_id} says something else now."))

    def counted(self, project, mode="mock"):
        return self.checks_quote(project, mode)["asset_version_ids"]

    def ladder_counts(self, project, mode="mock"):
        """How many checks the ladder's picture button adds for images that are already there."""
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            return ladder_generation.unchecked(session, self.context, row, mode)

    def said(self, quote):
        return (quote["available"], quote["unavailable_reason"], quote["quantity"], Decimal(quote["maximum_cost"]),
                quote["asset_version_ids"])


class LeftOutTests(LeftOutFixtures):
    def test_a_rejected_image_is_left_out_until_the_user_takes_it_back(self):
        self.ladder()
        project = self.made("byok")
        self.mark(project, "c1_1")
        quote = self.checks_quote(project, "byok")
        self.assertEqual(self.said(quote), (True, None, 5, Decimal("0.25"),
                                            self.ids(project, "c1_2", *ADS_OF["f2"], *ADS_OF["f3"])))
        self.mark(project, "c1_1", "passed")  # the latest mark counts
        self.assertEqual(self.checks_quote(project, "byok")["quantity"], 6)

    def test_an_image_whose_fact_changed_is_left_out_until_the_fact_is_as_it_was(self):
        project = self.made("byok")
        before = self.read_ideas(project)["understanding"]["facts"][0]["statement"]
        self.change_fact(project, "f1")
        self.assertEqual({self.statuses(project)[cid] for cid in ADS_OF["f1"]}, {"needs_redo"})
        self.assertEqual(self.said(self.checks_quote(project, "byok")),
                         (True, None, 4, Decimal("0.20"), self.ids(project, *ADS_OF["f2"], *ADS_OF["f3"])))
        self.edit_facts(project, self.set_fact("f1", statement=before))
        self.assertEqual(self.checks_quote(project, "byok")["quantity"], 6)

    def test_an_image_its_own_generation_stopped_is_left_out(self):
        project = self.made("byok")
        self.block(project, "c2_1")
        self.assertEqual(self.said(self.checks_quote(project, "byok")),
                         (True, None, 5, Decimal("0.25"), self.ids(project, *ADS_OF["f1"], "c2_2", *ADS_OF["f3"])))

    def test_a_failed_check_of_an_unusable_image_is_not_asked_for_again(self):
        self.ladder()
        project = self.made("byok")
        self.start_checks(project, "byok")
        self.run_checks(project, AsyncMock(return_value={"summary": "Everything passes", "findings": []}))
        self.assertEqual(self.checks_quote(project, "byok")["quantity"], 6)
        self.mark(project, "c1_1")
        self.block(project, "c2_1")
        self.assertEqual(self.counted(project, "byok"), self.ids(project, "c1_2", "c2_2", *ADS_OF["f3"]))

    def test_with_every_kind_only_the_usable_images_are_checked_and_paid_for(self):
        self.ladder()
        project = self.made("byok")
        self.mark(project, "c1_1")
        self.block(project, "c2_1")
        self.change_fact(project, "f3")
        usable = self.ids(project, "c1_2", "c2_2")
        quote = self.checks_quote(project, "byok")
        self.assertEqual(self.said(quote), (True, None, 2, Decimal("0.10"), usable))
        self.start_checks(project, "byok", quote_hash=quote["quote_hash"])
        self.assertEqual([call.asset_version_id for call in self.check_calls(project["id"])], usable)
        self.run_checks(project, AsyncMock(side_effect=lambda provider, model, credential, inputs, images: check_report(inputs)))
        self.assertEqual(self.said(self.checks_quote(project, "byok")), NOTHING)

    def test_when_no_image_is_left_there_is_nothing_to_check(self):
        self.ladder()
        project = self.made("mock")
        for fact_id in ("f1", "f2"):
            self.change_fact(project, fact_id)
        for combination_id in ADS_OF["f3"]:
            self.mark(project, combination_id)
        quote = self.checks_quote(project)
        self.assertEqual(self.said(quote), NOTHING)
        refused = self.start_checks(project, quote_hash=quote["quote_hash"], expect=409)
        self.assertEqual((refused["code"], refused["params"]["reason"]), ("checks_unavailable", "nothing_to_check"))
        self.assertEqual(self.check_calls(project["id"]), [])

    def test_without_the_ladder_an_old_rejection_does_not_count(self):
        """Its page has neither the rejection nor a way to take it back: a kept ad could never be checked again."""
        self.ladder()
        project = self.made("mock")
        self.mark(project, "c1_1")
        self.block(project, "c2_1")
        self.ladder(on=False)
        self.assertEqual(self.counted(project), self.ids(project, *ADS_OF["f1"], "c2_2", *ADS_OF["f3"]))

    def test_one_image_asked_for_by_name_is_checked_as_before(self):
        self.ladder()
        project = self.made("byok")
        self.mark(project, "c1_1")
        self.block(project, "c2_1")
        self.change_fact(project, "f3")
        for combination_id in ("c1_1", "c2_1", "c3_1"):
            with self.subTest(combination_id):
                [one] = self.ids(project, combination_id)
                quote = self.checks_quote(project, "byok", asset_version_id=one)
                self.assertEqual(self.said(quote), (True, None, 1, Decimal("0.05"), [one]))
                self.start_checks(project, "byok", quote_hash=quote["quote_hash"], asset_version_id=one)
        self.assertEqual([call.asset_version_id for call in self.check_calls(project["id"])],
                         self.ids(project, "c1_1", "c2_1", "c3_1"))

    def test_the_first_batch_and_the_worker_still_check_the_images_they_were_told_to(self):
        self.ladder()
        project = self.made("byok")
        self.mark(project, "c1_1")
        self.block(project, "c2_1")
        told = self.ids(project, "c1_1", "c2_1", "c3_1")
        with tenant_session(self.context) as session:
            row = ideas.get_ideas_project(session, self.context, project["id"])
            quoted, candidates, _ = ideas_checks._confirmed_before(session, self.context, row, "byok", told)
            self.assertEqual((quoted["quantity"], [c["asset_version_id"] for c in candidates]), (3, told))

    def test_another_workspace_is_refused_as_before(self):
        self.ladder()
        project, mine = self.made("mock"), self.context
        self.mark(project, "c1_1")
        quote_hash = self.checks_quote(project)["quote_hash"]
        self.context = self._make_context()
        self.checks_quote(project, expect=404)
        self.assertEqual(self.start_checks(project, quote_hash=quote_hash, expect=404)["code"], "marketing_project_not_found")
        self.context = mine
        self.assertEqual(self.check_calls(project["id"]), [])


class StaleQuoteTests(LeftOutFixtures):
    """What became unusable between the quote and the start is not paid for, and no image is paid for twice."""

    def refused_as_changed(self, project, quote):
        self.assertEqual(self.start_checks(project, "byok", quote_hash=quote["quote_hash"], expect=409)["code"],
                         "checks_quote_changed")
        self.assertEqual(self.check_calls(project["id"]), [])

    def test_an_image_rejected_after_the_quote_is_not_paid_for_and_none_is_paid_for_twice(self):
        self.ladder()
        project = self.made("byok")
        stale = self.checks_quote(project, "byok")
        self.mark(project, "c1_1")
        self.refused_as_changed(project, stale)
        self.start_checks(project, "byok")
        self.assertEqual(len(self.check_calls(project["id"])), 5)
        # Taken back while the others are being checked: only this one is left to pay for.
        self.mark(project, "c1_1", "passed")
        left = self.checks_quote(project, "byok")
        self.assertEqual(self.said(left), (True, None, 1, Decimal("0.05"), self.ids(project, "c1_1")))
        self.start_checks(project, "byok", quote_hash=left["quote_hash"])
        checked = [call.asset_version_id for call in self.check_calls(project["id"])]
        self.assertEqual((len(checked), len(set(checked))), (6, 6))

    def test_an_image_whose_fact_changed_after_the_quote_is_not_paid_for(self):
        project = self.made("byok")
        stale = self.checks_quote(project, "byok")
        self.change_fact(project, "f1")
        self.refused_as_changed(project, stale)

    def test_a_start_goes_by_the_facts_as_they_are_once_it_holds_the_lock(self):
        """An edit may commit after the start read the project and before it holds the lock."""
        project = self.made("byok")
        stale, lock = self.checks_quote(project, "byok"), ideas_checks._lock

        def edited_meanwhile(session, ctx, row):
            facts = [dict(fact) for fact in row.understanding_json["facts"]]
            facts[0]["statement"] = "Edited while the start waited."
            session.execute(type(row).__table__.update().where(type(row).id == row.id)
                            .values(understanding_json={**row.understanding_json, "facts": facts}))
            lock(session, ctx, row)
        with patch.object(ideas_checks, "_lock", side_effect=edited_meanwhile):
            self.refused_as_changed(project, stale)


class LadderCountTests(LeftOutFixtures):
    """The ladder's picture button names the checks of the images already there: those the quote for every image counts."""

    def test_the_ladder_counts_the_images_the_quote_counts(self):
        self.ladder()
        project = self.made("mock")
        self.assertEqual((self.ladder_counts(project), len(self.counted(project))), (6, 6))
        self.mark(project, "c1_1")
        self.block(project, "c2_1")
        self.change_fact(project, "f3")
        self.assertEqual((self.ladder_counts(project), len(self.counted(project))), (2, 2))
