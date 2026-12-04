#!/usr/bin/env bash
# docker compose for the self-hosted MarketAI stack, with the project name and
# the build-time env file filled in. Every other script goes through this.
#
#   deploy/vps/compose.sh ps
#   deploy/vps/compose.sh logs --tail 100 api
#
# ADS_CONFIG_DIR (default /srv/ads) holds the env files; build.env there
# carries the NEXT_PUBLIC_* values `next build` inlines (see README.md).
# ADS_PROJECT (default ads) names the Compose project; another name gives a
# separate database volume, used to rehearse a restore beside the live stack
# (start only postgres and release there: web would share the edge alias).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ADS_CONFIG_DIR="${ADS_CONFIG_DIR:-/srv/ads}"
build_env="$ADS_CONFIG_DIR/build.env"
args=(-f "$here/compose.yml" -p "${ADS_PROJECT:-ads}")
[[ -f $build_env ]] && args+=(--env-file "$build_env")
exec docker compose "${args[@]}" "$@"
