"""A test project can be a ladder test (#318, ADR 0020, test-ladder design E1).

Revision ID: zzy318a1b2c3
Revises: zzx315a1b2c3

``marketing_projects`` gains ``ladder_json``: a ladder test's terms (version, whether adds to cart are tracked, the
target cost and the three-round estimate), written when the test starts and never changed. It is null for every
existing row. A CHECK, ``ladder_json IS NULL OR flow = 'ads_test'``, keeps it to test projects.

``marketing_projects`` already forces RLS and grants SELECT, INSERT and UPDATE to the API (and SELECT and UPDATE
to the Worker, SELECT to readonly) on the whole table, so the new column needs no grant.

The previous release keeps running while this migrates: it never reads or writes the new column, and no ladder
test exists until the ladder start ships. Downgrade refuses while any row has ``ladder_json``, because dropping the
column would turn those ladder tests into tests of kept ads; with none, it drops the check and the column.
"""
from alembic import op
import sqlalchemy as sa

revision = "zzy318a1b2c3"
down_revision = "zzx315a1b2c3"
branch_labels = None
depends_on = None

CHECK = "ck_marketing_projects_ladder_test_only"


def upgrade():
    with op.batch_alter_table("marketing_projects") as batch:
        batch.add_column(sa.Column("ladder_json", sa.JSON(), nullable=True))
        batch.create_check_constraint(op.f(CHECK), "ladder_json IS NULL OR flow = 'ads_test'")


def downgrade():
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # The table FORCEs RLS: without this a role that cannot bypass it counts no rows and the guard passes.
        bind.execute(sa.text("SELECT set_config('row_security', 'off', true)"))
    if bind.execute(sa.text("SELECT COUNT(*) FROM marketing_projects WHERE ladder_json IS NOT NULL")).scalar():
        raise RuntimeError("ladder tests exist; dropping ladder_json would turn them into tests of kept ads")
    with op.batch_alter_table("marketing_projects") as batch:
        batch.drop_constraint(op.f(CHECK), type_="check")
        batch.drop_column("ladder_json")
