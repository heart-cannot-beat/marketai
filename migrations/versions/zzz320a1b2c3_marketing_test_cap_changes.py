"""Test cap changes: a ladder test's raised media budget and round cap (#320, ADR 0020).

Revision ID: zzz320a1b2c3
Revises: zzy318a1b2c3

``marketing_test_cap_changes`` is the append-only record of one raise of a ladder test's total media budget and
maximum number of rounds, with the numbers before and after. The latest row per test is its cap; earlier rows
stay as history. A test with no row keeps the cap of its first round's frozen plan, which is never rewritten.

The table is tenant owned: RLS enabled and forced, ``tenant_isolation`` policy, the project bound by a
Workspace-composite foreign key. The API reads and inserts it; the Worker and readonly roles read it. Nobody
updates or deletes a row. The grants are mirrored in ``deploy/postgres/domain-tenant-roles.sql``.

The previous release keeps running while this migrates: it never reads the new table, and no row exists until
this release's command writes one. Downgrade refuses while any row exists (the history would be lost); with none,
it drops the table.
"""
from alembic import op
import sqlalchemy as sa

revision = "zzz320a1b2c3"
down_revision = "zzy318a1b2c3"
branch_labels = None
depends_on = None

TABLE = "marketing_test_cap_changes"
NEW_WORKSPACE_OWNED = (TABLE,)


def upgrade():
    op.create_table(TABLE,
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("workspace_id", sa.String(64), sa.ForeignKey("workspaces.id"), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("from_media_budget", sa.Numeric(14, 2), nullable=False),
        sa.Column("media_budget", sa.Numeric(14, 2), nullable=False),
        sa.Column("from_max_small_rounds", sa.Integer(), nullable=False),
        sa.Column("max_small_rounds", sa.Integer(), nullable=False),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["workspace_id", "project_id"], ["marketing_projects.workspace_id", "marketing_projects.id"],
                                ondelete="RESTRICT", name="fk_marketing_test_cap_change_project"),
        sa.CheckConstraint("media_budget >= from_media_budget AND max_small_rounds >= from_max_small_rounds AND "
                           "(media_budget > from_media_budget OR max_small_rounds > from_max_small_rounds)", name="raised"),
    )
    op.create_index("ix_marketing_test_cap_changes_workspace_id", TABLE, ["workspace_id"])
    op.create_index("ix_marketing_test_cap_changes_project", TABLE, ["workspace_id", "project_id", "created_at"])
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
        raise RuntimeError("test cap changes exist; dropping them would lose the cap history")
    op.drop_index("ix_marketing_test_cap_changes_project", table_name=TABLE)
    op.drop_index("ix_marketing_test_cap_changes_workspace_id", table_name=TABLE)
    op.drop_table(TABLE)
