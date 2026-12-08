"""Ad QC marks (#315, ADR 0020): the user's pass / reject decisions on ads-first ads, append-only."""
from uuid import uuid4

from sqlalchemy import select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import new_id, utcnow
from app.marketing import ideas
from app.marketing.models import MarketingAdQcMarkRecord
from tests.test_marketing_ideas import MarketingIdeasFixtures


class IdeasQcFixtures(MarketingIdeasFixtures):
    def make(self, ctx=None, product_id=None):
        ctx = ctx or self.context
        with tenant_session(ctx) as session:
            row = ideas.create_ideas_project(session, ctx, product_id=product_id or self.product(ctx),
                                             source_text="Schedule charging from the Acme Charge app.",
                                             market="United States", ad_language="en-US")
            return row.id

    def ideas_create(self, **overrides):
        body = {"product_id": self.product(), "source_text": "Schedule charging from the Acme Charge app.",
                "market": "United States", "ad_language": "en-US", **overrides}
        return self.client.post("/api/v1/marketing/ideas", json=body, headers={"Idempotency-Key": uuid4().hex})


class AdQcMarkTableTests(IdeasQcFixtures):
    def test_marks_are_appended_not_overwritten(self):
        project_id = self.make()
        ad = self.plant_ad(project_id)
        with tenant_session(self.context) as session:
            for decision in ("passed", "rejected", "passed"):
                session.add(MarketingAdQcMarkRecord(id=new_id("mqc"), workspace_id=self.context.workspace_id,
                    project_id=project_id, asset_version_id=ad, decision=decision,
                    reasons_json=[] if decision == "passed" else ["product_wrong"], note="", actor_id="u1",
                    created_at=utcnow()))
            session.flush()
            rows = session.scalars(select(MarketingAdQcMarkRecord).where(
                MarketingAdQcMarkRecord.project_id == project_id)).all()
            self.assertEqual(len(rows), 3)
