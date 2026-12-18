"""A provider attempt can record that the platform accepted the job (#364).

Revision ID: zzzb364a1b2c3
Revises: zzza321a1b2c3

Some image platforms accept a job and deliver the picture later. The Worker records the platform's request
id and lookup handle as a ``provider_accepted`` event on the attempt before it waits, so a restarted Job only
looks the result up and never sends the job again. ``provider_attempt_events.event_type`` is checked against a
fixed list; this widens it by ``provider_accepted``.

Widening only relaxes the CHECK, so the previous release keeps running while this migrates: it never writes
the new value. On PostgreSQL the old CHECK is dropped by its exact name (a wrong name fails the upgrade rather
than leaving two checks), the new one is added ``NOT VALID`` and then validated. The whole upgrade runs in one
transaction, so the ACCESS EXCLUSIVE lock that dropping and adding the constraint take on
``provider_attempt_events`` is held until commit, through the validating scan: writers of provider events wait
for that long. No grant changes: the Worker already inserts events.

Downgrade refuses while any ``provider_accepted`` event exists (the request id of an accepted job would be
lost); with none, it restores the previous CHECK.
"""
import sqlalchemy as sa
from alembic import op

revision = "zzzb364a1b2c3"
down_revision = "zzza321a1b2c3"
branch_labels = None
depends_on = None

_EVENTS = "provider_attempt_events"
_EVENT_TYPE_CHECK = "ck_provider_attempt_events_ck_provider_attempt_event_type"
_TYPES = (
    "'dispatch_started', 'response_received', 'failure_classified', 'usage_reported', "
    "'certainty_resolved', 'reconciled', 'legacy_state_imported'"
)
_WIDENED = f"event_type IN ({_TYPES}, 'provider_accepted')"
_PREVIOUS = f"event_type IN ({_TYPES})"


def _replace_event_type_check(predicate: str) -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute(f'ALTER TABLE {_EVENTS} DROP CONSTRAINT "{_EVENT_TYPE_CHECK}"')
        op.execute(f'ALTER TABLE {_EVENTS} ADD CONSTRAINT "{_EVENT_TYPE_CHECK}" CHECK ({predicate}) NOT VALID')
        op.execute(f'ALTER TABLE {_EVENTS} VALIDATE CONSTRAINT "{_EVENT_TYPE_CHECK}"')
        return
    with op.batch_alter_table(_EVENTS, schema=None, recreate="always") as batch_op:
        batch_op.drop_constraint(op.f(_EVENT_TYPE_CHECK), type_="check")
        batch_op.create_check_constraint(op.f(_EVENT_TYPE_CHECK), predicate)


def upgrade() -> None:
    _replace_event_type_check(_WIDENED)


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # The table FORCEs RLS: without this a role that cannot bypass it counts no rows and the guard passes.
        bind.execute(sa.text("SELECT set_config('row_security', 'off', true)"))
    if bind.execute(sa.text(f"SELECT 1 FROM {_EVENTS} WHERE event_type = 'provider_accepted' LIMIT 1")).first():
        raise RuntimeError("cannot downgrade zzzb364a1b2c3: provider_accepted events exist")
    _replace_event_type_check(_PREVIOUS)
