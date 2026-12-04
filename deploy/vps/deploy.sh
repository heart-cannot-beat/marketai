#!/usr/bin/env bash
# Deploy the self-hosted MarketAI stack: pull, build, Release, restart.
#
#   /srv/ads/src/deploy/vps/deploy.sh [git ref]     # default: origin/main
#
# Merging to main does NOT deploy by itself any more; run this on the server
# (as the deploy user) after a merge.
#
#   1. fetch and check out the ref (detached) in /srv/ads/src
#   2. check every env file against its service contract (check_env.py)
#   3. wait until no other image build runs on the server (two products share
#      2 vCPU / 8 GB), then build release, api, worker and web one at a time;
#      the images being replaced are kept as :previous for a code rollback
#   4. start postgres, run the Release to completion (pre-release backup into
#      the bucket, Prisma + Alembic, role convergence, bucket probe + CORS);
#      a failed Release stops here and the running services keep their old
#      containers
#   5. recreate web, api and worker on the new images and wait for health
#
# Options: --no-pull (deploy the checkout as it is), --skip-build,
#          --build-only (steps 1 and 3: build the images ahead of a
#          maintenance window without touching the running stack).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
src="$(cd "$here/../.." && pwd)"
compose="$here/compose.sh"
config_dir="${ADS_CONFIG_DIR:-/srv/ads}"

pull=true
build=true
build_only=false
ref="origin/main"
for arg in "$@"; do
  case "$arg" in
    --no-pull) pull=false ;;
    --skip-build) build=false ;;
    --build-only) build_only=true ;;
    -*) echo "unknown option $arg" >&2; exit 2 ;;
    *) ref="$arg" ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }

if $pull; then
  step "1/5 code: $ref"
  git -C "$src" fetch --quiet origin
  git -C "$src" checkout --quiet --detach "$ref"
fi
echo "  at $(git -C "$src" log --oneline -1)"

if ! $build_only; then
  step "2/5 env files against the service contracts"
  python3 "$here/check_env.py" --config-dir "$config_dir"
fi

wait_for_other_builds() {
  local waited=0
  while pgrep -f 'docker(-compose)? .*build|buildx|buildkitd' >/dev/null 2>&1 \
     || docker ps --format '{{.Image}}' | grep -q '^moby/buildkit'; do
    if (( waited == 0 )); then
      echo "  another image build is running on this server; waiting for it to finish"
    fi
    sleep 15
    waited=$((waited + 15))
    if (( waited >= 3600 )); then
      echo "  still busy after an hour; giving up" >&2
      exit 1
    fi
  done
}

if $build; then
  step "3/5 build (one image at a time)"
  for image in ads-release ads-api ads-worker ads-web; do
    if docker image inspect "$image:latest" >/dev/null 2>&1; then
      docker image tag "$image:latest" "$image:previous"
    fi
  done
  for service in release api worker web; do
    wait_for_other_builds
    echo "  building $service"
    "$compose" --profile ops build "$service"
  done
fi

if $build_only; then
  echo ""
  echo "Images built at $(git -C "$src" rev-parse --short HEAD); the running stack was not touched."
  exit 0
fi

step "4/5 release"
"$compose" up -d --wait postgres
"$compose" run --rm release

step "5/5 restart web, api, worker"
"$compose" up -d --wait --remove-orphans web api worker
"$compose" ps
docker image prune -f --filter "label=com.docker.compose.project=ads" >/dev/null 2>&1 || true
echo ""
echo "Deployed $(git -C "$src" rev-parse --short HEAD)."
