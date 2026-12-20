"""QC marks record what a pass covered (#380).

Revision ID: zzzc380a1b2c3
Revises: zzzb364a1b2c3

``marketing_ad_qc_marks.covers_json`` is a nullable JSON column: for a pass given as a check it holds
``{"copy_hash": str, "check_id": str}``, what the pass saw when it was given. A rejection and every mark the old
command wrote keep SQL NULL. The table is append-only and its grants and RLS are table-wide, so nothing else changes.

The previous release keeps running while this migrates: it never reads or writes the column. Downgrade refuses
while any mark carries a cover (the evidence would be lost); with none, it drops the column.
"""
from alembic import op
import sqlalchemy as sa

revision = "zzzc380a1b2c3"
down_revision = "zzzb364a1b2c3"
branch_labels = None
depends_on = None

TABLE = "marketing_ad_qc_marks"


def upgrade():
    op.add_column(TABLE, sa.Column("covers_json", sa.JSON(none_as_null=True), nullable=True))


def downgrade():
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # The table FORCEs RLS: without this a role that cannot bypass it counts no rows and the guard passes.
        bind.execute(sa.text("SELECT set_config('row_security', 'off', true)"))
    if bind.execute(sa.text(f"SELECT COUNT(*) FROM {TABLE} WHERE covers_json IS NOT NULL")).scalar():
        raise RuntimeError("QC marks with covers exist; dropping the column would lose what the passes covered")
    with op.batch_alter_table(TABLE) as batch:
        batch.drop_column("covers_json")
