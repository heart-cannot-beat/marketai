#!/usr/bin/env bash
# docker compose for the self-hosted MarketAI stack, with the project name and
# the build-time env file filled in. Every other script goes through this.
#
#   deploy/vps/compose.sh ps
#   deploy/vps/compose.sh logs --tail 100 api
#
# ADS_CONFIG_DIR (default /srv/ads) holds the env files; build.env there
# carries the NEXT_PUBLIC_* values `next build` inlines (see README.md).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ADS_CONFIG_DIR="${ADS_CONFIG_DIR:-/srv/ads}"
build_env="$ADS_CONFIG_DIR/build.env"
args=(-f "$here/compose.yml" -p ads)
[[ -f $build_env ]] && args+=(--env-file "$build_env")
exec docker compose "${args[@]}" "$@"
