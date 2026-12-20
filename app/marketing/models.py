"""Marketing planning aggregates and immutable revision history."""
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (JSON, Boolean, CheckConstraint, DateTime, Index, ForeignKey, ForeignKeyConstraint, Integer, Numeric, String, Text,
                        UniqueConstraint)
from sqlalchemy.orm import Mapped, mapped_column

from app.adapters.persistence.database import Base
from app.adapters.persistence.models import utcnow


class MarketingProjectRecord(Base):
    __tablename__ = "marketing_projects"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_marketing_projects_workspace_id"),
        Index("ix_marketing_projects_history", "workspace_id", "created_at", "id"),
        ForeignKeyConstraint(["workspace_id", "product_id"], ["products.workspace_id", "products.id"], ondelete="RESTRICT"),
        # ADR 0019: a test project names the ads-first ideas it came from, in its own Workspace.
        ForeignKeyConstraint(["workspace_id", "source_project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_project_source"),
        Index("ix_marketing_projects_source", "workspace_id", "source_project_id"),
        CheckConstraint("flow <> 'ads_test' OR source_project_id IS NOT NULL", name="test_project_source"),
        CheckConstraint("ladder_json IS NULL OR flow = 'ads_test'", name="ladder_test_only"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    product_id: Mapped[str | None] = mapped_column(String(64))
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    state: Mapped[str] = mapped_column(String(40), nullable=False, default="input")
    source_text: Mapped[str] = mapped_column(Text, nullable=False)
    understanding_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    plan_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # ADR 0018: "plan_first" projects keep the plan-confirmed flow; "ads_first" projects hold
    # ideas (market, ad language and the Ideas document) and never a plan in step 1. ADR 0019: an
    # "ads_test" project (``app.marketing.ad_tests``) is kept ads taken to a test, plan-confirmed from the start.
    flow: Mapped[str] = mapped_column(String(20), nullable=False, default="plan_first", server_default="plan_first")
    market: Mapped[str | None] = mapped_column(String(80), nullable=True)
    ad_language: Mapped[str | None] = mapped_column(String(35), nullable=True)
    ideas_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # A test project's ads-first ideas; null for every other project (#247).
    source_project_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # A ladder test's terms (design E1): set when the test starts, never changed; null for every other project (#318).
    ladder_json: Mapped[dict | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingFirstBatchRecord(Base):
    """One "start" of the ads-first opening (#193): read the product, draft, generate, under one confirmed maximum.

    The steps stay ordinary records -- the product intake, the planning calls, the generation runs -- each
    reserved and settled on its own. This row only remembers which intake it began with, the product and
    ideas it created, the maximum the user confirmed, the maxima reserved so far and why it stopped.
    """
    __tablename__ = "marketing_first_batches"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_marketing_first_batches_workspace_id"),
        UniqueConstraint("workspace_id", "intake_id", name="uq_marketing_first_batch_intake"),
        Index("ix_marketing_first_batches_project", "workspace_id", "project_id"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_first_batch_project"),
        ForeignKeyConstraint(["workspace_id", "product_id"], ["products.workspace_id", "products.id"],
                             ondelete="RESTRICT", name="fk_marketing_first_batch_product"),
        ForeignKeyConstraint(["workspace_id", "operation_id"], ["operation_records.workspace_id", "operation_records.id"],
                             ondelete="RESTRICT", name="fk_marketing_first_batch_operation"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    intake_id: Mapped[str] = mapped_column(String(64), nullable=False)
    project_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    product_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    market: Mapped[str] = mapped_column(String(80), nullable=False)
    ad_language: Mapped[str] = mapped_column(String(35), nullable=False)
    strategy_language: Mapped[str] = mapped_column(String(10), nullable=False)
    execution_mode: Mapped[str] = mapped_column(String(10), nullable=False)
    state: Mapped[str] = mapped_column(String(32), nullable=False)
    selected_variant: Mapped[str | None] = mapped_column(String(200), nullable=True)
    attention_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # The image settings confirmed with the price and every step admitted so far, with its maximum.
    progress_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    confirmed_max_cost: Mapped[str] = mapped_column(String(32), nullable=False)
    reserved_total: Mapped[str] = mapped_column(String(32), nullable=False)
    quote_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(64), nullable=False)
    initiator_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingAdKeepRecord(Base):
    """The user's current "keep" mark on one ad of an ads_first project; changes are audited."""
    __tablename__ = "marketing_ad_keeps"
    __table_args__ = (
        UniqueConstraint("workspace_id", "project_id", "asset_version_id", name="uq_marketing_ad_keep"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    asset_version_id: Mapped[str] = mapped_column(String(64), nullable=False)
    kept: Mapped[bool] = mapped_column(Boolean, nullable=False)
    actor_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingAdQcMarkRecord(Base):
    """Append-only record of one QC decision on an ads-first ad (#315, ADR 0020): ``passed`` or ``rejected`` with reasons.

    Never updated: the latest row per ad is its current mark, earlier rows stay as history.
    """
    __tablename__ = "marketing_ad_qc_marks"
    __table_args__ = (
        Index("ix_marketing_ad_qc_marks_ad", "workspace_id", "project_id", "asset_version_id", "created_at"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_ad_qc_mark_project"),
        CheckConstraint("decision IN ('passed', 'rejected')", name="decision"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    asset_version_id: Mapped[str] = mapped_column(String(64), nullable=False)
    decision: Mapped[str] = mapped_column(String(16), nullable=False)
    reasons_json: Mapped[list] = mapped_column(JSON, nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    actor_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # What a pass saw when it was given (#380): {"copy_hash": str, "check_id": str}. NULL for a rejection and for a
    # mark the old command made, which covers nothing.
    covers_json: Mapped[dict | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingImageCheckOrderRecord(Base):
    """Append-only order for the one automatic check of an image made after a cost confirmation (#381, ADR 0020).

    The API writes it when the user confirms a cost whose button price included the check; it records what they
    agreed to pay (``quantity`` checks, each at most ``unit_maximum``, ``maximum_cost`` in all, against
    ``quote_hash``). The Worker reads it when the image is made and admits the check on that authority, so it
    cannot write one. Never updated or deleted; a run has at most one.
    """
    __tablename__ = "marketing_image_check_orders"
    __table_args__ = (
        UniqueConstraint("workspace_id", "generation_run_id", name="uq_marketing_image_check_orders_run"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_image_check_order_project"),
        ForeignKeyConstraint(["workspace_id", "generation_run_id"], ["generation_runs.workspace_id", "generation_runs.id"],
                             ondelete="RESTRICT", name="fk_marketing_image_check_order_run"),
        CheckConstraint("quantity >= 1", name="quantity"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    generation_run_id: Mapped[str] = mapped_column(String(64), nullable=False)
    execution_mode: Mapped[str] = mapped_column(String(20), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    provider: Mapped[str] = mapped_column(String(40), nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    unit_maximum: Mapped[str] = mapped_column(String(32), nullable=False)
    maximum_cost: Mapped[str] = mapped_column(String(32), nullable=False)
    quote_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    actor_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingTestCapChangeRecord(Base):
    """Append-only record of one raise of a ladder test's media budget and round cap (#320).

    Never updated: a raise never lowers either number (``raised``), so the highest of each over a test's rows --
    its latest raise -- is its cap, and earlier rows stay as history. A test with none keeps the cap of its first
    round's plan.
    """
    __tablename__ = "marketing_test_cap_changes"
    __table_args__ = (
        Index("ix_marketing_test_cap_changes_project", "workspace_id", "project_id", "created_at"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_test_cap_change_project"),
        CheckConstraint("media_budget >= from_media_budget AND max_small_rounds >= from_max_small_rounds AND "
                        "(media_budget > from_media_budget OR max_small_rounds > from_max_small_rounds)", name="raised"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    from_media_budget: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    media_budget: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    from_max_small_rounds: Mapped[int] = mapped_column(Integer, nullable=False)
    max_small_rounds: Mapped[int] = mapped_column(Integer, nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    actor_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingIdeasExportRecord(Base):
    """Append-only evidence of what took ads-first ads from draft to download (#198, ADR 0018).

    ``verification``: the facts one "check before download" confirmed, the ads whose appearance the user
    confirmed, the check findings the user accepted, and the product version it published.
    One that came from passing an ad (#380) also names that pass: ``qc_mark_id`` in ``content_json``.
    ``download``: the ads one download handed out and the download intents it created. Never updated: an
    ad's status is derived from these rows, the project's facts and the image's check.
    """
    __tablename__ = "marketing_ideas_export_records"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_marketing_ideas_export_records_workspace_id"),
        Index("ix_marketing_ideas_export_records_project", "workspace_id", "project_id"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_ideas_export_record_project"),
        CheckConstraint("kind IN ('verification', 'download')", name="record_kind"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    # The project revision the decision produced (a verification) or was made at (a download).
    project_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    actor_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    content_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    # The creative-library product version a verification published, if it published one.
    library_version_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingIdeasUploadRecord(Base):
    """An image the user uploaded, placed under one ad of ads-first ideas (#200, design doc §5.3).

    The image is an external creative (#168) of the project's product whose uploader declared the right
    to use it. ``intent_json`` is the ad's ``ideas_intent`` when the user placed it: the claim, the way of
    telling, the understanding as it was and the facts the ad cites, so the image is checked, verified and
    downloaded like a generated one. Never updated or deleted; one image is one ad of the ideas."""
    __tablename__ = "marketing_ideas_uploads"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_marketing_ideas_uploads_workspace_id"),
        UniqueConstraint("workspace_id", "project_id", "asset_version_id", name="uq_marketing_ideas_upload_ad"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_ideas_upload_project"),
        ForeignKeyConstraint(["workspace_id", "asset_version_id"], ["asset_versions.workspace_id", "asset_versions.id"],
                             ondelete="RESTRICT", name="fk_marketing_ideas_upload_asset_version"),
        ForeignKeyConstraint(["workspace_id", "external_creative_id"], ["external_creatives.workspace_id", "external_creatives.id"],
                             ondelete="RESTRICT", name="fk_marketing_ideas_upload_external_creative"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    combination_id: Mapped[str] = mapped_column(String(64), nullable=False)
    external_creative_id: Mapped[str] = mapped_column(String(64), nullable=False)
    asset_version_id: Mapped[str] = mapped_column(String(64), nullable=False)
    intent_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    intent_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    actor_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingProductPhotoRecord(Base):
    """A photo the user added to a product of ads-first ideas (#233, design doc §5.2 and §5.7).

    The image went through the reference upload gate like any library upload (``reference_objects``); this
    row says it is a photo of this product, what the user said it shows (``role``) and in which ideas they
    added it. Until the user checks it, it is an unchecked photo like the ones the product's reading found:
    it may only make drafts. The rights are declared when it is checked, never here. One image is one photo
    of a product; a row is never updated or deleted."""
    __tablename__ = "marketing_product_photos"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_marketing_product_photos_workspace_id"),
        UniqueConstraint("workspace_id", "product_id", "reference_object_id", name="uq_marketing_product_photo_object"),
        Index("ix_marketing_product_photos_product", "workspace_id", "product_id"),
        ForeignKeyConstraint(["workspace_id", "product_id"], ["products.workspace_id", "products.id"],
                             ondelete="RESTRICT", name="fk_marketing_product_photo_product"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_product_photo_project"),
        ForeignKeyConstraint(["workspace_id", "reference_object_id"], ["reference_objects.workspace_id", "reference_objects.id"],
                             ondelete="RESTRICT", name="fk_marketing_product_photo_object"),
        CheckConstraint("role IN ('main', 'angle', 'detail', 'logo')", name="photo_role"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    product_id: Mapped[str] = mapped_column(String(64), nullable=False)
    # The ideas the user added it from; the photo is the product's, every ads-first project of it sees it.
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    reference_object_id: Mapped[str] = mapped_column(String(64), nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False)
    actor_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingRevisionRecord(Base):
    __tablename__ = "marketing_revisions"
    __table_args__ = (
        UniqueConstraint("workspace_id", "project_id", "revision", name="uq_marketing_revision"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"], ondelete="RESTRICT"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    reason: Mapped[str] = mapped_column(String(64), nullable=False)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    content_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class PlanningCallRecord(Base):
    __tablename__ = "marketing_planning_calls"
    __table_args__ = (
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"], ondelete="RESTRICT"),
        ForeignKeyConstraint(["workspace_id", "operation_id"], ["operation_records.workspace_id", "operation_records.id"], ondelete="RESTRICT"),
        ForeignKeyConstraint(["workspace_id", "job_id"], ["jobs.workspace_id", "jobs.id"], ondelete="RESTRICT"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    operation_id: Mapped[str] = mapped_column(String(64), nullable=False)
    job_id: Mapped[str] = mapped_column(String(64), nullable=False)
    input_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    state: Mapped[str] = mapped_column(String(20), nullable=False)
    execution_mode: Mapped[str] = mapped_column(String(20), nullable=False)
    provider: Mapped[str] = mapped_column(String(40), nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    input_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    output_json: Mapped[dict | None] = mapped_column(JSON)
    maximum_cost: Mapped[str] = mapped_column(String(32), nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class MarketingGenerationLinkRecord(Base):
    __tablename__ = "marketing_generation_links"
    __table_args__ = (
        UniqueConstraint("workspace_id", "project_id", "plan_revision", "combination_id", name="uq_marketing_generation_link"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"], ondelete="RESTRICT"),
        ForeignKeyConstraint(["workspace_id", "draft_id"], ["generation_drafts.workspace_id", "generation_drafts.id"], ondelete="RESTRICT"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    plan_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    combination_id: Mapped[str] = mapped_column(String(64), nullable=False)
    draft_id: Mapped[str] = mapped_column(String(64), nullable=False)


class MarketingElementDraftRecord(Base):
    """The generation draft of one version of an ads-first ad made from one of the original's pictures (#321).

    A version is the original ad with one element changed; each of the original's pictures is the edit source of
    one picture of each version, so one revision and one version combination have one draft per original picture
    (``marketing_generation_links`` allows one draft per combination). Append-only: preparing the same pictures
    again returns the same drafts."""
    __tablename__ = "marketing_element_drafts"
    __table_args__ = (
        UniqueConstraint("workspace_id", "project_id", "plan_revision", "combination_id", "base_asset_version_id",
                         name="uq_marketing_element_draft"),
        Index("ix_marketing_element_drafts_draft", "workspace_id", "draft_id"),
        ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                             ondelete="RESTRICT", name="fk_marketing_element_draft_project"),
        ForeignKeyConstraint(["workspace_id", "draft_id"], ["generation_drafts.workspace_id", "generation_drafts.id"],
                             ondelete="RESTRICT", name="fk_marketing_element_draft_draft"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)
    plan_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    combination_id: Mapped[str] = mapped_column(String(64), nullable=False)
    base_asset_version_id: Mapped[str] = mapped_column(String(64), nullable=False)
    draft_id: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class ProductBrandKitRecord(Base):
    """Append-only brand baseline versions; a product's current kit is its latest version."""
    __tablename__ = "product_brand_kits"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_product_brand_kit_workspace_id"),
        UniqueConstraint("workspace_id", "product_id", "version", name="uq_product_brand_kit_version"),
        ForeignKeyConstraint(["workspace_id", "product_id"], ["products.workspace_id", "products.id"],
                             ondelete="RESTRICT", name="fk_product_brand_kit_product"),
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False, index=True)
    product_id: Mapped[str] = mapped_column(String(64), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    content_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(128))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
