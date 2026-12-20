"""Check orders: what the user agreed to pay for the automatic check of an image (#381, ADR 0020).

Revision ID: zzzd381a1b2c3
Revises: zzzc380a1b2c3

``marketing_image_check_orders`` is the append-only record of one cost confirmation that included an automatic
check: ``quantity`` checks, each at most ``unit_maximum``, ``maximum_cost`` in all, against ``quote_hash``. The
Worker reads it when the image is made and admits the check on that authority, so it is the proof of what the
user agreed to pay: nobody updates or deletes a row, and the Worker cannot write one. A run has at most one.

The table is tenant owned: RLS enabled and forced, ``tenant_isolation`` policy, the project and the run bound
by Workspace-composite foreign keys. The API reads and inserts it; the Worker and readonly roles read it. The
grants are mirrored in ``deploy/postgres/domain-tenant-roles.sql``.

The previous release keeps running while this migrates: it never reads the new table, and no row exists until
this release's cost confirmation writes one. Downgrade refuses while any row exists (the proof would be lost);
with none, it drops the table.
"""
from alembic import op
import sqlalchemy as sa

revision = "zzzd381a1b2c3"
down_revision = "zzzc380a1b2c3"
branch_labels = None
depends_on = None

TABLE = "marketing_image_check_orders"
NEW_WORKSPACE_OWNED = (TABLE,)


def upgrade():
    op.create_table(TABLE,
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("workspace_id", sa.String(64), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("generation_run_id", sa.String(64), nullable=False),
        sa.Column("execution_mode", sa.String(20), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(40), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("unit_maximum", sa.String(32), nullable=False),
        sa.Column("maximum_cost", sa.String(32), nullable=False),
        sa.Column("quote_hash", sa.String(64), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("workspace_id", "generation_run_id", name="uq_marketing_image_check_orders_run"),
        sa.ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                                ondelete="RESTRICT", name="fk_marketing_image_check_order_project"),
        sa.ForeignKeyConstraint(["workspace_id", "generation_run_id"], ["generation_runs.workspace_id", "generation_runs.id"],
                                ondelete="RESTRICT", name="fk_marketing_image_check_order_run"),
        sa.CheckConstraint("quantity >= 1", name="quantity"),
    )
    op.create_index("ix_marketing_image_check_orders_workspace_id", TABLE, ["workspace_id"])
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
        raise RuntimeError("image check orders exist; dropping them would lose what the user agreed to pay")
    op.drop_index("ix_marketing_image_check_orders_workspace_id", table_name=TABLE)
    op.drop_table(TABLE)
