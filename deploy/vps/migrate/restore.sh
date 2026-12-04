#!/usr/bin/env bash
# Restore the two Railway databases into the self-hosted PostgreSQL, then run
# the Release on them. One-off, for the move; runs on the server.
#
#   restore.sh <dir> [--replace] [--no-release]
#
# <dir> holds marketai_control.sql.gz and marketai_domain.sql.gz: full
# plain-SQL pg_dumps (owners and grants included) taken by from-railway.sh
# `dump`. Plain SQL because Railway runs PostgreSQL 18 and the server 16:
# 16's pg_restore cannot read an 18 archive, but 16 runs the SQL once the one
# 17+ setting in its preamble (SET transaction_timeout) is left out. Steps:
#
#   1. start postgres; refuse if the two databases already exist, unless
#      --replace (then web, api and worker are stopped and both databases
#      dropped first -- for a rehearsal copy being replaced by the final one)
#   2. deploy/postgres/apply-roles.sh: the role topology and both empty
#      databases, with the role passwords carried over from Railway
#   3. psql each dump as the superuser in ONE transaction with
#      ON_ERROR_STOP: any error leaves that database empty, not half-loaded
#   4. the Release (pre-release backup, Prisma + Alembic, role convergence,
#      bucket probe and CORS), exactly as deploy.sh runs it; --no-release
#      skips it (a rehearsal before r2.env has the bucket token: then run
#      `compose.sh run --rm release` once it has)
#   5. row count and content hash of every table into <dir>/counts-vps.txt,
#      to compare with the same query on Railway (from-railway.sh `counts`)
#   6. deploy/release/restore-rehearsal.sh: a backup of the restored data
#      restores on this server too (sibling databases, dropped afterwards)
#
# Never prints a credential. On failure only psql's first ERROR lines, cut
# short, are shown; the full log (DETAIL and CONTEXT can quote row data)
# stays in <dir>, mode 600.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
compose="$here/../compose.sh"
src="$(cd "$here/../../.." && pwd)"
config_dir="${ADS_CONFIG_DIR:-/srv/ads}"
dir="${1:?usage: restore.sh <dir with marketai_control.sql.gz and marketai_domain.sql.gz> [--replace] [--no-release]}"
shift
replace=false
release=true
for arg in "$@"; do
  case "$arg" in
    --replace) replace=true ;;
    --no-release) release=false ;;
    *) echo "unknown option $arg" >&2; exit 2 ;;
  esac
done
dir="$(cd "$dir" && pwd)"
umask 077

for db in marketai_control marketai_domain; do
  [[ -s $dir/$db.sql.gz ]] || { echo "missing $dir/$db.sql.gz" >&2; exit 1; }
done

su_psql() { "$compose" exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$@"' psql "$@"; }

echo "==> 1/6 postgres"
"$compose" up -d --wait postgres
existing="$(su_psql -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datname IN ('marketai_control','marketai_domain')")"
if [[ $existing != 0 ]]; then
  if ! $replace; then
    echo "marketai_control / marketai_domain already exist; pass --replace to drop and restore again" >&2
    exit 1
  fi
  echo "  --replace: stopping web, api, worker and dropping both databases"
  "$compose" stop web api worker >/dev/null 2>&1 || true
  su_psql -d postgres -c "DROP DATABASE IF EXISTS marketai_control WITH (FORCE)"
  su_psql -d postgres -c "DROP DATABASE IF EXISTS marketai_domain WITH (FORCE)"
fi

echo "==> 2/6 roles and empty databases (apply-roles.sh)"
"$compose" run --rm --no-deps -T --entrypoint bash release deploy/postgres/apply-roles.sh

echo "==> 3/6 load the dumps (owners and grants kept, one transaction each)"
for db in marketai_control marketai_domain; do
  log="$dir/$db.restore.log"
  started=$SECONDS
  if gzip -dc "$dir/$db.sql.gz" \
       | sed '/^SET transaction_timeout = 0;$/d' \
       | su_psql -q --single-transaction -d "$db" -f - > "$log" 2>&1; then
    echo "  $db loaded in $((SECONDS - started))s"
  else
    echo "  $db: load failed and was rolled back; psql said:" >&2
    grep -m 5 -E '(^|: )ERROR:' "$log" | cut -c1-240 >&2 || true
    exit 1
  fi
done

if $release; then
  echo "==> 4/6 release"
  started=$SECONDS
  "$compose" run --rm release
  echo "  release finished in $((SECONDS - started))s"
else
  echo "==> 4/6 release skipped (--no-release)"
fi

echo "==> 5/6 row counts and content hashes"
for db in marketai_control marketai_domain; do
  su_psql -q -d "$db" -At -f - < "$here/table_fingerprints.sql" | sed "s/^/$db /"
done > "$dir/counts-vps.txt"
echo "  $(wc -l < "$dir/counts-vps.txt") tables -> $dir/counts-vps.txt (compare: from-railway.sh counts)"

echo "==> 6/6 backup and restore on this server (deploy/release/restore-rehearsal.sh)"
# Dumps both restored databases and restores them into sibling databases on
# this PostgreSQL, then compares versions, row counts, money totals and
# content hashes. It runs with the postgres service's own client tools
# (PostgreSQL 16, like the daily backup): the release image carries 18's,
# whose pg_restore sends a 17+ setting that a 16 server rejects. The owner
# and superuser URLs reach the container through the environment. Only the
# PASS/FAIL summary is shown here; the full report (it prints totals) goes to
# <dir>/restore-rehearsal.log.
set -a
# shellcheck disable=SC1091
. "$config_dir/release.env"
set +a
if "$compose" run --rm --no-deps -T --entrypoint bash \
     -v "$src/deploy/release:/release-scripts:ro" \
     -e CONTROL_OWNER_DATABASE_URL -e DOMAIN_OWNER_DATABASE_URL -e SUPERUSER_DATABASE_URL \
     postgres /release-scripts/restore-rehearsal.sh > "$dir/restore-rehearsal.log" 2>&1; then
  grep -E '^=== Restore Rehearsal:' "$dir/restore-rehearsal.log" | sed 's/^/  /'
else
  echo "  restore-rehearsal.sh failed:" >&2
  grep -E '^  FAIL:|^=== ' "$dir/restore-rehearsal.log" | sed -E 's/(source|restored)=[^ ]*/\1=…/g' >&2 || true
  exit 1
fi
