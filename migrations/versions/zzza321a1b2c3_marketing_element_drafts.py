"""Element drafts: one generation draft per version and original picture (#321, ADR 0020).

Revision ID: zzza321a1b2c3
Revises: zzz320a1b2c3

``marketing_element_drafts`` links the generation draft of one version of an ads-first ad (the original ad with
one element changed) to the ideas revision, the version combination and the original picture it edits. Each of
the original's pictures is the edit source of one picture of each version, so one revision and one combination
have one draft per original picture, which ``marketing_generation_links`` (one draft per combination) cannot hold.
A preview reads the row to freeze the version's intent; preparing the same pictures again reads it to return the
same drafts.

The table is tenant owned: RLS enabled and forced, ``tenant_isolation`` policy, the project and the draft bound by
Workspace-composite foreign keys. The API reads and inserts it; the Worker and readonly roles read it. Nobody
updates or deletes a row. The grants are mirrored in ``deploy/postgres/domain-tenant-roles.sql``.

The previous release keeps running while this migrates: it never reads the new table, and no row exists until
this release's command writes one. Downgrade refuses while any row exists (the drafts would lose the version and
picture they make); with none, it drops the table.
"""
from alembic import op
import sqlalchemy as sa

revision = "zzza321a1b2c3"
down_revision = "zzz320a1b2c3"
branch_labels = None
depends_on = None

TABLE = "marketing_element_drafts"
NEW_WORKSPACE_OWNED = (TABLE,)


def upgrade():
    op.create_table(TABLE,
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("workspace_id", sa.String(64), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("plan_revision", sa.Integer(), nullable=False),
        sa.Column("combination_id", sa.String(64), nullable=False),
        sa.Column("base_asset_version_id", sa.String(64), nullable=False),
        sa.Column("draft_id", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("workspace_id", "project_id", "plan_revision", "combination_id", "base_asset_version_id",
                            name="uq_marketing_element_draft"),
        sa.ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                                ondelete="RESTRICT", name="fk_marketing_element_draft_project"),
        sa.ForeignKeyConstraint(["workspace_id", "draft_id"], ["generation_drafts.workspace_id", "generation_drafts.id"],
                                ondelete="RESTRICT", name="fk_marketing_element_draft_draft"),
    )
    op.create_index("ix_marketing_element_drafts_workspace_id", TABLE, ["workspace_id"])
    op.create_index("ix_marketing_element_drafts_draft", TABLE, ["workspace_id", "draft_id"])
    if op.get_bind().dialect.name == "postgresql":
        op.execute(f'ALTER TABLE "{TABLE}" ENABLE ROW LEVEL SECURITY')
        op.execute(f'ALTER TABLE "{TABLE}" FORCE ROW LEVEL SECURITY')
        op.execute(f'''CREATE POLICY tenant_isolation ON "{TABLE}"
            USING (marketai_context_is_current(workspace_id))
            WITH CHECK (marketai_context_is_current(workspace_id))''')
        op.execute(f'GRANT SELECT, INSERT ON TABLE "{TABLE}" TO marketai_domain_api')
        op.execute(f'GRANT SELECT ON TABLE "{TABLE}" TO marketai_domain_worker, marketai_domain_readonly')


def downgrade():
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # The table FORCEs RLS: without this a role that cannot bypass it counts no rows and the guard passes.
        bind.execute(sa.text("SELECT set_config('row_security', 'off', true)"))
    if bind.execute(sa.text(f"SELECT COUNT(*) FROM {TABLE}")).scalar():
        raise RuntimeError("element drafts exist; dropping them would lose which version and picture each draft makes")
    op.drop_index("ix_marketing_element_drafts_draft", table_name=TABLE)
    op.drop_index("ix_marketing_element_drafts_workspace_id", table_name=TABLE)
    op.drop_table(TABLE)
