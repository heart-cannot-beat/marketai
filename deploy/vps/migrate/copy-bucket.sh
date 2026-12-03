#!/usr/bin/env bash
# Copy every object from the Railway bucket to the R2 uploads bucket, then
# prove nothing is missing. One-off, for the move; runs on the server.
#
#   copy-bucket.sh            copy (re-runnable: objects already there with
#                             the same size are skipped), then check
#   copy-bucket.sh --check    check only
#
# Credentials come from $ADS_CONFIG_DIR/migration/railway-bucket.env
# (import_railway_env.py) and $ADS_CONFIG_DIR/r2.env (set-r2.sh) and reach
# rclone through the environment only. rclone runs without a config file.
# Objects keep their Content-Type and user metadata (-M). Nothing is ever
# deleted on either side.
#
# The check is one-way: every Railway object must exist in R2 with the same
# size (`rclone check --one-way --size-only`). R2 may hold more (the new
# Release's own probes and pre-release backups). Object counts and total
# bytes of both sides are printed as evidence.
set -euo pipefail

config_dir="${ADS_CONFIG_DIR:-/srv/ads}"
check_only=false
[[ ${1:-} == --check ]] && check_only=true

set -a
# shellcheck disable=SC1091
. "$config_dir/migration/railway-bucket.env"
# shellcheck disable=SC1091
. "$config_dir/r2.env"
set +a

export RCLONE_CONFIG=/dev/null
# Source: Railway's S3-compatible bucket.
export RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_PROVIDER=Other RCLONE_CONFIG_SRC_ENV_AUTH=false
export RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$RAILWAY_BUCKET_ACCESS_KEY_ID"
export RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$RAILWAY_BUCKET_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_SRC_ENDPOINT="$RAILWAY_BUCKET_ENDPOINT"
export RCLONE_CONFIG_SRC_REGION="$RAILWAY_BUCKET_REGION"
if [[ $RAILWAY_BUCKET_ADDRESSING_STYLE == path ]]; then
  export RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true
else
  export RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=false
fi
# Destination: R2. NO_HEAD as in /srv/backups (rclone 1.60 + R2); uploads
# still carry Content-MD5, which R2 verifies.
export RCLONE_CONFIG_DST_TYPE=s3 RCLONE_CONFIG_DST_PROVIDER=Cloudflare RCLONE_CONFIG_DST_ENV_AUTH=false
export RCLONE_CONFIG_DST_REGION=auto RCLONE_CONFIG_DST_NO_CHECK_BUCKET=true RCLONE_CONFIG_DST_NO_HEAD=true
export RCLONE_CONFIG_DST_ACCESS_KEY_ID="$AWS_ACCESS_KEY_ID"
export RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_DST_ENDPOINT="$MARKETAI_BLOB_STORE_S3_ENDPOINT_URL"
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY RAILWAY_BUCKET_ACCESS_KEY_ID RAILWAY_BUCKET_SECRET_ACCESS_KEY

src="src:$RAILWAY_BUCKET_NAME"
dst="dst:$MARKETAI_BLOB_STORE_S3_BUCKET"

size_of() { rclone size --json "$1" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["count"], d["bytes"])'; }

if ! $check_only; then
  echo "==> copy Railway bucket -> R2"
  rclone copy "$src" "$dst" -M --size-only --transfers 8 --checkers 16 \
    --stats 30s --stats-one-line --stats-log-level NOTICE 2>&1 \
    | grep -v -i -E 'access.?key|secret|signature' || true
fi

echo "==> check: every Railway object is in R2 with the same size"
read -r src_count src_bytes < <(size_of "$src")
read -r dst_count dst_bytes < <(size_of "$dst")
echo "  Railway: $src_count objects, $src_bytes bytes"
echo "  R2:      $dst_count objects, $dst_bytes bytes"
if rclone check "$src" "$dst" --one-way --size-only 2>&1 | tail -3; then
  echo "  OK: nothing missing"
else
  echo "  MISSING objects in R2 (see above); run again without --check" >&2
  exit 1
fi
