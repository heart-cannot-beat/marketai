#!/usr/bin/env bash
# Daily backup hook for the self-hosted MarketAI stack.
#
# install.sh copies this file to /srv/ads/backup.sh, where the server's daily
# backup (/srv/backups/run.sh, 03:00 Asia/Tokyo) calls it as
#
#   /srv/ads/backup.sh <output dir>
#
# It runs deploy/release/backup.sh -- the same logical dump the Release takes
# before migrating -- for both databases, writing
# marketai_{control,domain}_<time>_<sha>.dump (pg_dump --format=custom) and a
# .meta.json beside each into <output dir>. run.sh then tars, age-encrypts,
# uploads to R2 and keeps 30 days; it also packs /srv/ads/*.env (the secrets
# that decrypt data inside the dumps). This hook does none of that itself.
#
# The dump runs in a throwaway container of the postgres service's own image
# (PostgreSQL 16 client for a 16 server, so the monthly drill's pg_restore
# reads it), on the product's private network, as the calling user. The owner
# connection strings come from release.env and reach the container through
# the environment, never the command line. Nothing secret is printed.
set -euo pipefail

out="${1:?usage: backup.sh <output dir>}"
src="${ADS_SRC_DIR:-/srv/ads/src}"
config_dir="${ADS_CONFIG_DIR:-/srv/ads}"
[[ -d $out ]] || { echo "output dir $out does not exist" >&2; exit 1; }

set -a
# shellcheck disable=SC1091
. "$config_dir/release.env"
set +a

"$src/deploy/vps/compose.sh" run --rm --no-deps -T \
  --user "$(id -u):$(id -g)" \
  --entrypoint bash \
  -v "$src/deploy/release:/backup-scripts:ro" \
  -v "$out:/backup-out" \
  -e CONTROL_OWNER_DATABASE_URL \
  -e DOMAIN_OWNER_DATABASE_URL \
  -e BACKUP_DIR=/backup-out \
  -e BACKUP_LABEL=daily \
  -e BACKUP_RETENTION_DAYS=0 \
  -e HOME=/tmp \
  postgres /backup-scripts/backup.sh

dumps=("$out"/marketai_control_*.dump "$out"/marketai_domain_*.dump)
for dump in "${dumps[@]}"; do
  [[ -s $dump ]] || { echo "missing or empty: $(basename "$dump")" >&2; exit 1; }
  [[ $(head -c 5 "$dump") == PGDMP ]] || { echo "not a pg_dump archive: $(basename "$dump")" >&2; exit 1; }
done
echo "ads backup: $(ls "$out" | wc -l) files"
