#!/usr/bin/env bash
# Install the host-side pieces of the self-hosted MarketAI stack.
# Run on the server as the deploy user (sudo is used for systemd only).
#
#   install.sh hook     /srv/ads/backup.sh  <- deploy/vps/backup-hook.sh
#                       (replaces the base layer's placeholder hook; the daily
#                       backup starts dumping both databases)
#   install.sh timer    clinkai-ads-dispatch.{service,timer} -> systemd, enabled
#   install.sh site     /srv/edge/sites/ads.caddy for ADS_DOMAIN (build.env),
#                       then reload the edge Caddy. Only after the DNS record
#                       points at this server: Caddy requests the certificate
#                       as soon as it reads the site.
#   install.sh status   what is installed
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
config_dir="${ADS_CONFIG_DIR:-/srv/ads}"
sites_dir="${EDGE_SITES_DIR:-/srv/edge/sites}"

domain() {
  local value
  value="$(set -a; . "$config_dir/build.env" >/dev/null 2>&1; printf '%s' "${ADS_DOMAIN:-}")"
  [[ $value =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || {
    echo "ADS_DOMAIN in $config_dir/build.env is missing or not a host name" >&2
    exit 1
  }
  printf '%s' "$value"
}

install_hook() {
  install -m 750 "$here/backup-hook.sh" "$config_dir/backup.sh"
  echo "installed $config_dir/backup.sh"
}

install_timer() {
  sudo install -m 644 "$here/systemd/clinkai-ads-dispatch.service" \
    "$here/systemd/clinkai-ads-dispatch.timer" /etc/systemd/system/
  sudo systemctl daemon-reload
  sudo systemctl enable --now clinkai-ads-dispatch.timer
  systemctl list-timers clinkai-ads-dispatch.timer --no-pager
}

install_site() {
  local host tmp
  host="$(domain)"
  tmp="$(mktemp)"
  sed "s/@ADS_DOMAIN@/$host/g" "$here/ads.caddy" > "$tmp"
  install -m 644 "$tmp" "$sites_dir/ads.caddy"
  rm -f "$tmp"
  echo "installed $sites_dir/ads.caddy for $host"
  /srv/edge/reload.sh
}

status() {
  if grep -q CLINKAI_PLACEHOLDER_HOOK "$config_dir/backup.sh" 2>/dev/null; then
    echo "hook:  placeholder (not installed)"
  elif cmp -s "$here/backup-hook.sh" "$config_dir/backup.sh"; then
    echo "hook:  installed, current"
  else
    echo "hook:  installed, differs from deploy/vps/backup-hook.sh (re-run: install.sh hook)"
  fi
  systemctl list-timers clinkai-ads-dispatch.timer --no-pager 2>/dev/null | head -3 || true
  if [[ -f $sites_dir/ads.caddy ]]; then echo "site:  $sites_dir/ads.caddy"; else echo "site:  not installed"; fi
}

case "${1:-status}" in
  hook) install_hook ;;
  timer) install_timer ;;
  site) install_site ;;
  status) status ;;
  *) echo "usage: install.sh hook|timer|site|status" >&2; exit 2 ;;
esac
