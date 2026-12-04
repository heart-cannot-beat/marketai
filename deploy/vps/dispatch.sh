#!/usr/bin/env bash
# One entitlement-dispatch run (`npm run ops:dispatch-entitlements` in the web
# image), started every 5 minutes by clinkai-ads-dispatch.timer.
#
# systemd never starts the oneshot unit again while a run is still active, so
# an overlapping run is skipped; the lock below covers a manual run started
# beside the timer. The run must exit: TimeoutStartSec in the unit stops a
# hung one.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec flock --nonblock --conflict-exit-code 0 /tmp/ads-dispatch.lock \
  "$here/compose.sh" run --rm --no-deps -T dispatcher
