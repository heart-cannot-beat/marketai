#!/usr/bin/env bash
# Restore the two Railway databases into the self-hosted PostgreSQL, then run
# the Release on them. One-off, for the move; runs on the server.
#
#   restore.sh <dir> [--replace]
#
# <dir> holds marketai_control.dump and marketai_domain.dump: full
# pg_dump --format=custom archives (owners and grants included) taken by
# from-railway.sh `dump`. Steps:
#
#   1. start postgres; refuse if the two databases already exist, unless
#      --replace (then web, api and worker are stopped and both databases
#      dropped first -- for a rehearsal copy being replaced by the final one)
#   2. deploy/postgres/apply-roles.sh: the role topology and both empty
#      databases, with the role passwords carried over from Railway
#   3. pg_restore each archive as the superuser, keeping owners and grants
#   4. the Release (pre-release backup, Prisma + Alembic, role convergence,
#      bucket probe and CORS), exactly as deploy.sh runs it
#   5. row counts of every table into <dir>/counts-vps.txt, to compare with
#      the same query on Railway (from-railway.sh `counts`)
#
# Never prints a credential.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
compose="$here/../compose.sh"
dir="${1:?usage: restore.sh <dir with marketai_control.dump and marketai_domain.dump> [--replace]}"
replace="${2:-}"
dir="$(cd "$dir" && pwd)"

for db in marketai_control marketai_domain; do
  [[ -s $dir/$db.dump ]] || { echo "missing $dir/$db.dump" >&2; exit 1; }
done

su_psql() { "$compose" exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$@"' psql "$@"; }

echo "==> 1/5 postgres"
"$compose" up -d --wait postgres
existing="$(su_psql -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datname IN ('marketai_control','marketai_domain')")"
if [[ $existing != 0 ]]; then
  if [[ $replace != --replace ]]; then
    echo "marketai_control / marketai_domain already exist; pass --replace to drop and restore again" >&2
    exit 1
  fi
  echo "  --replace: stopping web, api, worker and dropping both databases"
  "$compose" stop web api worker >/dev/null 2>&1 || true
  su_psql -d postgres -c "DROP DATABASE IF EXISTS marketai_control WITH (FORCE)"
  su_psql -d postgres -c "DROP DATABASE IF EXISTS marketai_domain WITH (FORCE)"
fi

echo "==> 2/5 roles and empty databases (apply-roles.sh)"
"$compose" run --rm --no-deps -T --entrypoint bash release deploy/postgres/apply-roles.sh

echo "==> 3/5 pg_restore (owners and grants kept)"
for db in marketai_control marketai_domain; do
  log="$dir/$db.restore.log"
  if "$compose" exec -T postgres sh -c 'exec pg_restore -U "$POSTGRES_USER" -d "$1" --exit-on-error' pg_restore "$db" \
       < "$dir/$db.dump" > "$log" 2>&1; then
    echo "  $db restored"
  else
    echo "  $db: pg_restore failed; first lines of $log:" >&2
    head -5 "$log" >&2
    exit 1
  fi
done

echo "==> 4/5 release"
"$compose" run --rm release

echo "==> 5/5 row counts"
for db in marketai_control marketai_domain; do
  su_psql -d "$db" -At -F ' ' -f - < "$here/table_counts.sql" | sed "s/^/$db /"
done > "$dir/counts-vps.txt"
echo "  $(wc -l < "$dir/counts-vps.txt") tables counted -> $dir/counts-vps.txt"
