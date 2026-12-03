#!/usr/bin/env bash
# Move MarketAI's state from Railway to the self-hosted server. One-off.
# Runs on an operator's machine that has the Railway CLI (logged in) and SSH
# access to the server; values go from one to the other through pipes and are
# never printed or written on this machine.
#
#   from-railway.sh env      Railway variables of web, api, worker, dispatcher
#                            and release -> import_railway_env.py on the server
#                            (writes /srv/ads/*.env, mode 600)
#   from-railway.sh dump     pg_dump both databases (plain SQL, gzipped) inside
#                            the Railway PostgreSQL service ->
#                            <server>:/srv/ads/migration/<db>.sql.gz (SHA-256
#                            and completeness checked on arrival)
#   from-railway.sh counts   row count and content hash of every table on
#                            Railway, next to the server's counts-vps.txt
#                            (restore.sh); prints only the tables that differ
#
# Required environment:
#   VPS_SSH            ssh destination, e.g. deploy@<server>
#   RAILWAY_PROJECT    Railway project name or id (`railway list`)
#   ADS_DOMAIN         public host name (env only), e.g. ads.example
# Optional:
#   RAILWAY_ENV        Railway environment (default production)
#   VPS_SSH_OPTS       extra ssh options, e.g. "-i ~/.ssh/id_ed25519 -o IdentitiesOnly=yes"
#
# Read-only on Railway: variables are read, pg_dump and SELECTs run inside
# the PostgreSQL service. Nothing there is changed.
set -euo pipefail

: "${VPS_SSH:?set VPS_SSH, e.g. deploy@<server>}"
project="${RAILWAY_PROJECT:?set RAILWAY_PROJECT to the Railway project name or id}"
environment="${RAILWAY_ENV:-production}"
if [[ ! $project =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  # `railway ssh -p` and `railway variables -p` take the project id.
  project="$(railway list --json | python3 -c '
import json, sys
name = sys.argv[1]
ids = [p["id"] for p in json.load(sys.stdin) if p.get("name") == name]
if len(ids) != 1:
    sys.exit(f"Railway project {name!r}: {len(ids)} matches")
print(ids[0])' "$project")"
fi
remote_dir=/srv/ads/migration
src=/srv/ads/src/deploy/vps/migrate
# shellcheck disable=SC2206
ssh_opts=(${VPS_SSH_OPTS:-})

on_server() { ssh "${ssh_opts[@]}" "$VPS_SSH" "$@"; }
in_railway_postgres() {
  railway ssh -p "$project" -e "$environment" -s marketai-postgres -- "$@"
}

cmd_env() {
  : "${ADS_DOMAIN:?set ADS_DOMAIN to the public host name}"
  local service first=1
  {
    printf '{'
    for service in marketai-web marketai-api marketai-worker marketai-dispatcher marketai-release; do
      (( first )) || printf ','
      first=0
      printf '"%s":' "$service"
      railway variables --json -p "$project" -e "$environment" -s "$service"
    done
    printf '}'
  } | on_server "python3 $src/import_railway_env.py --domain '$ADS_DOMAIN'"
}

cmd_dump() {
  local db
  on_server "install -d -m 700 $remote_dir"
  for db in marketai_control marketai_domain; do
    echo "==> $db"
    # Whole database, owners and grants kept, from the service's own pg_dump
    # (client and server versions match). Plain SQL, not the custom format:
    # Railway runs PostgreSQL 18, the server 16 (see restore.sh).
    in_railway_postgres "sh -c 'set -e; f=\$(mktemp -d)/$db.sql; pg_dump -Fp -h 127.0.0.1 -U \"\${PGUSER:-postgres}\" -d $db -f \"\$f\"; gzip \"\$f\"; echo -----BEGIN DUMP-----; base64 -w0 \"\$f.gz\"; echo; echo \"-----END DUMP \$(sha256sum \"\$f.gz\" | cut -d\" \" -f1)-----\"; rm -rf \"\$(dirname \"\$f\")\"'" \
      | on_server "python3 $src/receive_dump.py $remote_dir/$db.sql.gz"
  done
}

cmd_counts() {
  local db sql railway_counts
  # The SQL goes over as base64, so no shell on the way can mangle its quotes.
  sql="$(base64 < "$(dirname "${BASH_SOURCE[0]}")/table_fingerprints.sql" | tr -d '\n')"
  railway_counts="$(mktemp)"
  trap 'rm -f "$railway_counts"' RETURN
  for db in marketai_control marketai_domain; do
    in_railway_postgres "sh -c 'echo $sql | base64 -d | psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U \"\${PGUSER:-postgres}\" -d $db -At -f -'" \
      | tr -d '\r' | grep -E '^[A-Za-z_0-9]+ [0-9]+ [0-9a-f]{32}$' | sed "s/^/$db /"
  done > "$railway_counts"
  echo "Railway: $(wc -l < "$railway_counts") tables counted and hashed"
  if on_server "cat $remote_dir/counts-vps.txt" | diff -u --label railway --label server "$railway_counts" -; then
    echo "Every table has the same rows (count and content hash) on Railway and on the server."
  else
    echo "Tables differ (lines above: table, row count, content hash)." >&2
    return 1
  fi
}

case "${1:-}" in
  env) cmd_env ;;
  dump) cmd_dump ;;
  counts) cmd_counts ;;
  *) echo "usage: from-railway.sh env|dump|counts" >&2; exit 2 ;;
esac
