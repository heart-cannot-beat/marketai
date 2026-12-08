"""Ad QC marks: the user's pass / reject decisions on ads-first ads (#315, ADR 0020).

Revision ID: zzx315a1b2c3
Revises: zzw250a1b2c3

``marketing_ad_qc_marks`` is the append-only record of one QC decision on one ad of an ads-first project:
``passed``, or ``rejected`` with reasons and an optional note. The latest row per ad is its current mark; earlier
rows stay as history. ``marketing_ad_keeps`` is left alone.

The table is tenant owned: RLS enabled and forced, ``tenant_isolation`` policy, the project bound by a
Workspace-composite foreign key. The API reads and inserts it; the Worker and readonly roles read it. Nobody
updates or deletes a row. The grants are mirrored in ``deploy/postgres/domain-tenant-roles.sql``.

The previous release keeps running while this migrates: it never reads the new table, and no row exists until
this release's command writes one. Downgrade refuses while any row exists (the history would be lost); with none,
it drops the table.
"""
from alembic import op
import sqlalchemy as sa

revision = "zzx315a1b2c3"
down_revision = "zzw250a1b2c3"
branch_labels = None
depends_on = None

TABLE = "marketing_ad_qc_marks"
NEW_WORKSPACE_OWNED = (TABLE,)


def upgrade():
    op.create_table(TABLE,
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("workspace_id", sa.String(64), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("asset_version_id", sa.String(64), nullable=False),
        sa.Column("decision", sa.String(16), nullable=False),
        sa.Column("reasons_json", sa.JSON(), nullable=False),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                                ondelete="RESTRICT", name="fk_marketing_ad_qc_mark_project"),
        sa.CheckConstraint("decision IN ('passed', 'rejected')", name="decision"),
    )
    op.create_index("ix_marketing_ad_qc_marks_workspace_id", TABLE, ["workspace_id"])
    op.create_index("ix_marketing_ad_qc_marks_ad", TABLE,
                    ["workspace_id", "project_id", "asset_version_id", "created_at"])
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
        raise RuntimeError("ad QC marks exist; dropping them would lose the QC history")
    op.drop_index("ix_marketing_ad_qc_marks_ad", table_name=TABLE)
    op.drop_index("ix_marketing_ad_qc_marks_workspace_id", table_name=TABLE)
    op.drop_table(TABLE)
