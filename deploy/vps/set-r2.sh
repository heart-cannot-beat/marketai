#!/usr/bin/env bash
# Store the R2 token for the uploads bucket in $ADS_CONFIG_DIR/r2.env (mode 600).
#
# Run it yourself, in your own terminal, so the token never passes through a
# chat or a log:
#
#   ssh -t <user>@<server> bash /srv/ads/src/deploy/vps/set-r2.sh
#
# It asks for the token's Access Key ID and Secret Access Key without echoing
# them, takes the account endpoint from the server's backup settings
# (/srv/backups/.env, same Cloudflare account) or asks for it, writes r2.env,
# then lists the bucket once to prove the token works. It prints OK or the
# failing step, never a value. Re-run it to rotate the token.
#
# Environment: ADS_CONFIG_DIR (default /srv/ads), ADS_BUCKET (default
# clinkai-ads-files), BACKUP_ENV_FILE (default /srv/backups/.env).
set -euo pipefail

config_dir="${ADS_CONFIG_DIR:-/srv/ads}"
bucket="${ADS_BUCKET:-clinkai-ads-files}"
backup_env="${BACKUP_ENV_FILE:-/srv/backups/.env}"
target="$config_dir/r2.env"

[[ -t 0 ]] || { echo "Run this in an interactive terminal (ssh -t)." >&2; exit 1; }

endpoint=""
if [[ -r $backup_env ]]; then
  endpoint="$(set -a; . "$backup_env" >/dev/null 2>&1; printf '%s' "${R2_ENDPOINT:-}")"
fi
if [[ -z $endpoint ]]; then
  read -r -p "R2 endpoint (https://<account id>.r2.cloudflarestorage.com): " endpoint
fi
case "$endpoint" in
  https://*.r2.cloudflarestorage.com|https://*.r2.cloudflarestorage.com/) endpoint="${endpoint%/}" ;;
  *) echo "That endpoint does not look like an R2 account endpoint." >&2; exit 1 ;;
esac

echo "Bucket: $bucket"
read -rs -p "Access Key ID for the $bucket token (hidden): " key_id; echo
read -rs -p "Secret Access Key (hidden): " secret; echo
[[ -n $key_id && -n $secret ]] || { echo "Both values are required." >&2; exit 1; }
[[ $key_id != *"'"* && $secret != *"'"* ]] || { echo "Unexpected quote in a value." >&2; exit 1; }

# Prove the token before replacing anything: list the bucket (rclone, no
# config file, everything from the environment; NO_HEAD as in /srv/backups).
if command -v rclone >/dev/null 2>&1; then
  if RCLONE_CONFIG=/dev/null \
     RCLONE_CONFIG_ADS_TYPE=s3 RCLONE_CONFIG_ADS_PROVIDER=Cloudflare \
     RCLONE_CONFIG_ADS_REGION=auto RCLONE_CONFIG_ADS_ENV_AUTH=false \
     RCLONE_CONFIG_ADS_NO_CHECK_BUCKET=true RCLONE_CONFIG_ADS_NO_HEAD=true \
     RCLONE_CONFIG_ADS_ACCESS_KEY_ID="$key_id" \
     RCLONE_CONFIG_ADS_SECRET_ACCESS_KEY="$secret" \
     RCLONE_CONFIG_ADS_ENDPOINT="$endpoint" \
     rclone lsf --max-depth 1 "ads:$bucket" >/dev/null 2>&1; then
    echo "Token check: listing $bucket OK"
  else
    echo "Token check FAILED: the token cannot list $bucket. Nothing was written." >&2
    exit 1
  fi
fi

umask 077
tmp="$target.tmp"
cat > "$tmp" <<ENV
# Uploads bucket (Cloudflare R2). Written by deploy/vps/set-r2.sh. Mode 600.
# Read by api, worker and release only (deploy/vps/compose.yml).
MARKETAI_BLOB_STORE_ADAPTER='s3_versionless'
MARKETAI_BLOB_STORE_S3_BUCKET='$bucket'
MARKETAI_BLOB_STORE_S3_ENDPOINT_URL='$endpoint'
MARKETAI_BLOB_STORE_S3_REGION='auto'
MARKETAI_BLOB_STORE_S3_ADDRESSING_STYLE='virtual'
AWS_ACCESS_KEY_ID='$key_id'
AWS_SECRET_ACCESS_KEY='$secret'
ENV
chmod 600 "$tmp"
mv "$tmp" "$target"
unset key_id secret
echo "Wrote $target (mode 600)."
