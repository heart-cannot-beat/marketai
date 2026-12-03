#!/usr/bin/env bash
# Restore both databases from a daily backup (backup-hook.sh's dumps).
#
#   restore-backup.sh <dir> [--replace]
#
# <dir> holds marketai_control_*.dump and marketai_domain_*.dump as the daily
# backup wrote them (pg_dump --format=custom --no-owner --no-privileges), for
# example /srv/backups/restore/<time>/ads/ after /srv/backups/fetch.sh. The
# env files must already be back in $ADS_CONFIG_DIR (from the backup's
# _config/): the role passwords and the tenant-context secret in release.env
# are the ones the restored data was written with.
#
#   1. start postgres; refuse if the databases exist, unless --replace (then
#      web, api and worker are stopped and both databases dropped)
#   2. deploy/postgres/apply-roles.sh: roles and both empty databases
#   3. pg_restore (PostgreSQL 16's, in the postgres container) each dump as
#      its schema owner, so every object belongs to marketai_control_owner /
#      marketai_domain_owner as a migration would have left it (the owner's
#      default privileges grant the control-plane app role its access)
#   4. deploy/postgres/release.sh: domain roles, target check, Alembic (no-op
#      at the backup's head), the runtime grant matrix
#   5. row count and content hash of every table -> <dir>/counts-restored.txt
#
# Then start the stack with deploy.sh --no-pull, which runs the full Release.
# Set ADS_PROJECT to rehearse into a separate Compose project (only postgres
# and release are started here). Never prints a credential.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
compose="$here/compose.sh"
dir="${1:?usage: restore-backup.sh <dir with the daily dumps> [--replace]}"
replace="${2:-}"
dir="$(cd "$dir" && pwd)"

pick() {
  local matches=("$dir"/"$1"_*.dump)
  [[ -s ${matches[-1]} ]] || { echo "no $1_*.dump in $dir" >&2; exit 1; }
  basename "${matches[-1]}"
}
control_dump="$(pick marketai_control)"
domain_dump="$(pick marketai_domain)"
echo "control: $control_dump"
echo "domain:  $domain_dump"

su_psql() { "$compose" exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$@"' psql "$@"; }
in_release() {
  "$compose" run --rm --no-deps -T --entrypoint bash release -c "$1"
}

echo "==> 1/5 postgres"
"$compose" up -d --wait postgres
existing="$(su_psql -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datname IN ('marketai_control','marketai_domain')")"
if [[ $existing != 0 ]]; then
  if [[ $replace != --replace ]]; then
    echo "marketai_control / marketai_domain already exist; pass --replace to drop them and restore" >&2
    exit 1
  fi
  echo "  --replace: stopping web, api, worker and dropping both databases"
  "$compose" stop web api worker >/dev/null 2>&1 || true
  su_psql -d postgres -c "DROP DATABASE IF EXISTS marketai_control WITH (FORCE)"
  su_psql -d postgres -c "DROP DATABASE IF EXISTS marketai_domain WITH (FORCE)"
fi

echo "==> 2/5 roles and empty databases (apply-roles.sh)"
in_release "deploy/postgres/apply-roles.sh"

echo "==> 3/5 pg_restore as the schema owners"
# PostgreSQL 16's pg_restore, inside the postgres container (the daily dumps
# come from 16's pg_dump). The release image's 18 pg_restore would send a 17+
# setting that a 16 server rejects. --role makes every object belong to the
# schema owner, as a migration would have left it.
restore_as_owner() {
  "$compose" exec -T postgres sh -c \
    'exec pg_restore -U "$POSTGRES_USER" --role="$1" --no-owner --no-privileges --exit-on-error -d "$2"' \
    pg_restore "$1" "$2" < "$dir/$3"
}
restore_as_owner marketai_control_owner marketai_control "$control_dump"
echo "  marketai_control restored"
restore_as_owner marketai_domain_owner marketai_domain "$domain_dump"
echo "  marketai_domain restored"

echo "==> 4/5 domain roles and grants (deploy/postgres/release.sh)"
in_release "PYTHON=python3 ALEMBIC=alembic deploy/postgres/release.sh"

echo "==> 5/5 row counts and content hashes"
for db in marketai_control marketai_domain; do
  su_psql -q -d "$db" -At -f - < "$here/migrate/table_fingerprints.sql" | sed "s/^/$db /"
done > "$dir/counts-restored.txt"
echo "  $(wc -l < "$dir/counts-restored.txt") tables -> $dir/counts-restored.txt"
echo "Next: $here/deploy.sh --no-pull (runs the full Release and starts web, api, worker)."
