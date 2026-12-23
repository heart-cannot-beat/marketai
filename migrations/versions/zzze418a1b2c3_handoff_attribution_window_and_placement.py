"""A handoff records the round's own attribution window and placement (#418, ADR 0021).

Revision ID: zzze418a1b2c3
Revises: zzzd381a1b2c3

A marketing handoff freezes the round's conditions in ``experiment_versions`` and projects them to
``contextual_verdict_projections`` for Localization to read. Until now it wrote a fixed window, 7 days after a
click and 1 day after a view. A test project's round has its own window, and two of the five a test may choose
count only clicks (``1d_click``, ``7d_click``) or only views (``1d_view``); its placement is text the user may
edit, up to 2000 characters. Neither fits:

- ``attribution_click_window_days`` and ``attribution_view_window_days`` were each checked ``BETWEEN 1 AND 90``.
  They become ``BETWEEN 0 AND 90``, 0 meaning that kind is not counted, and a new check refuses a row where
  both are 0.
- ``placement`` was ``VARCHAR(40)`` in both tables. It becomes ``VARCHAR(2000)``, the length a test's placement
  may have (``app.marketing.contracts.Text``). PostgreSQL refuses a longer value; SQLite never enforced the
  width, so the test suite did not see it.

Both tables are shared with the delivery experiments and Scale. Existing rows are untouched: every one of them
satisfies the wider limits. The change only relaxes what a row may hold, so the previous release keeps running
while this migrates.

On PostgreSQL the two old checks are dropped by their exact names (a wrong name fails the upgrade instead of
leaving two checks), each new check is added ``NOT VALID`` and then validated, and widening a ``VARCHAR`` is a
catalog-only change: no table rewrite and no index rebuild. The whole upgrade runs in one transaction, so the
ACCESS EXCLUSIVE lock those statements take on the two tables is held until commit, through the validating
scan of ``experiment_versions``: a handoff or an experiment freeze waits for that long. The append-only
triggers on ``experiment_versions`` are row triggers and do not fire. No grant changes.

Downgrade refuses while any row needs the new limits (a day count of 0, or a placement longer than 40
characters): such a row is a handoff's frozen evidence and cannot be rewritten to fit. With none, it restores
the previous checks and widths.
"""
import sqlalchemy as sa
from alembic import op

revision = "zzze418a1b2c3"
down_revision = "zzzd381a1b2c3"
branch_labels = None
depends_on = None

_VERSIONS = "experiment_versions"
_PROJECTIONS = "contextual_verdict_projections"
_CLICK = "ck_experiment_versions_ck_ev_click_window"
_VIEW = "ck_experiment_versions_ck_ev_view_window"
_EITHER = "ck_experiment_versions_attribution_window"
_EITHER_PREDICATE = "attribution_click_window_days + attribution_view_window_days > 0"
_NARROW, _WIDE = 40, 2000
_NEWEST_FIRST = "ix_cvp_asset_confirmed"


def _day_checks(lowest: int) -> tuple[tuple[str, str], ...]:
    return ((_CLICK, f"attribution_click_window_days BETWEEN {lowest} AND 90"),
            (_VIEW, f"attribution_view_window_days BETWEEN {lowest} AND 90"))


def _add_check(name: str, predicate: str) -> None:
    op.execute(f'ALTER TABLE {_VERSIONS} ADD CONSTRAINT "{name}" CHECK ({predicate}) NOT VALID')
    op.execute(f'ALTER TABLE {_VERSIONS} VALIDATE CONSTRAINT "{name}"')


def _placement(batch_op, before: int, after: int) -> None:
    batch_op.alter_column("placement", existing_type=sa.String(length=before), type_=sa.String(length=after),
                          existing_nullable=False)


def _sqlite_projection_placement(before: int, after: int) -> None:
    """SQLite changes a column by rebuilding the table, and the rebuild reads the indexes back without their
    sort order: put the newest-first index back as it was made."""
    with op.batch_alter_table(_PROJECTIONS, schema=None) as batch_op:
        _placement(batch_op, before, after)
    op.drop_index(_NEWEST_FIRST, table_name=_PROJECTIONS)
    op.create_index(_NEWEST_FIRST, _PROJECTIONS, ["workspace_id", "asset_version_id", sa.text("confirmed_at DESC")])


def upgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        for name, predicate in _day_checks(0):
            op.execute(f'ALTER TABLE {_VERSIONS} DROP CONSTRAINT "{name}"')
            _add_check(name, predicate)
        _add_check(_EITHER, _EITHER_PREDICATE)
        for table in (_VERSIONS, _PROJECTIONS):
            op.execute(f"ALTER TABLE {table} ALTER COLUMN placement TYPE VARCHAR({_WIDE})")
        return
    with op.batch_alter_table(_VERSIONS, schema=None, recreate="always") as batch_op:
        for name, predicate in _day_checks(0):
            batch_op.drop_constraint(op.f(name), type_="check")
            batch_op.create_check_constraint(op.f(name), predicate)
        batch_op.create_check_constraint(op.f(_EITHER), _EITHER_PREDICATE)
        _placement(batch_op, _NARROW, _WIDE)
    _sqlite_projection_placement(_NARROW, _WIDE)


def downgrade() -> None:
    bind = op.get_bind()
    postgresql = bind.dialect.name == "postgresql"
    if postgresql:
        # Both tables FORCE RLS: without this a role that cannot bypass it counts no rows and the guard passes.
        bind.execute(sa.text("SELECT set_config('row_security', 'off', true)"))
    needs_new_limits = (
        (_VERSIONS, f"attribution_click_window_days = 0 OR attribution_view_window_days = 0"
                    f" OR length(placement) > {_NARROW}"),
        (_PROJECTIONS, f"length(placement) > {_NARROW}"),
    )
    for table, predicate in needs_new_limits:
        if bind.execute(sa.text(f"SELECT 1 FROM {table} WHERE {predicate} LIMIT 1")).first():
            raise RuntimeError(
                "cannot downgrade zzze418a1b2c3: handoffs recorded with a click-only or view-only attribution "
                f"window, or a placement longer than {_NARROW} characters, exist in {table}")
    if postgresql:
        for table in (_PROJECTIONS, _VERSIONS):
            op.execute(f"ALTER TABLE {table} ALTER COLUMN placement TYPE VARCHAR({_NARROW})")
        op.execute(f'ALTER TABLE {_VERSIONS} DROP CONSTRAINT "{_EITHER}"')
        for name, predicate in _day_checks(1):
            op.execute(f'ALTER TABLE {_VERSIONS} DROP CONSTRAINT "{name}"')
            _add_check(name, predicate)
        return
    _sqlite_projection_placement(_WIDE, _NARROW)
    with op.batch_alter_table(_VERSIONS, schema=None, recreate="always") as batch_op:
        batch_op.drop_constraint(op.f(_EITHER), type_="check")
        for name, predicate in _day_checks(1):
            batch_op.drop_constraint(op.f(name), type_="check")
            batch_op.create_check_constraint(op.f(name), predicate)
        _placement(batch_op, _WIDE, _NARROW)
