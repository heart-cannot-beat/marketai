#!/usr/bin/env bash
# Live deployment validator for a running deployment: Railway, or the
# self-hosted server in deploy/vps/.
#
# Requires a reachable Web URL and optionally an API private URL.
# Does not modify any state; strictly read-only checks.
#
# Usage:
#   WEB_URL=https://ads.example \
#   API_PRIVATE_URL=http://api:8000 \
#   PROBE_HOST=ads.example \
#     ./deploy/railway/validate-live.sh
#
# RAILWAY_WEB_URL and RAILWAY_API_PRIVATE_URL are still read when the
# generic names are unset.
#
# When run from outside the private network (e.g. CI or a developer
# machine), API private URL checks are skipped gracefully. PROBE_HOST, when
# set, is the server's public host name: the API, PostgreSQL and the Web's
# own port must refuse a direct connection from where this runs (on the
# self-hosted server only 80 and 443 answer).
set -euo pipefail

WEB_URL="${WEB_URL:-${RAILWAY_WEB_URL:-}}"
: "${WEB_URL:?WEB_URL is required (e.g. https://ads.example)}"
API_PRIVATE_URL="${API_PRIVATE_URL:-${RAILWAY_API_PRIVATE_URL:-}}"
PROBE_HOST="${PROBE_HOST:-}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
DIM='\033[2m'
RESET='\033[0m'

failures=0
pass() { printf "${GREEN}  ✓ %s${RESET}\n" "$1"; }
fail() { printf "${RED}  ✗ %s${RESET}\n" "$1"; failures=$((failures + 1)); }
skip() { printf "${YELLOW}  ⊘ %s${RESET}\n" "$1"; }
http_status() {
  local status
  if status=$(curl -s -o /dev/null -w '%{http_code}' --max-time "$1" "$2" 2>/dev/null); then
    printf '%s' "$status"
  else
    printf '000'
  fi
}

echo "Live deployment validation"
echo "=========================="

# ── 1. Web readiness ─────────────────────────────────────────────────
echo ""
echo "Web service"

web_status=$(http_status 10 "${WEB_URL%/}/api/readiness")
if [[ "$web_status" == "200" ]]; then
  pass "Web readiness returns HTTP 200"
else
  fail "Web readiness returned HTTP $web_status (expected 200)"
fi

# Check a public page rather than `/`: the root intentionally redirects to
# login and a redirect response need not carry the final page's headers.
web_page_headers=$(curl -fsS -D - -o /dev/null --max-time 10 \
  "${WEB_URL%/}/auth/login" 2>/dev/null || true)
# HTTP/2 status lines carry no reason phrase ("HTTP/2 200"), HTTP/1.1 ones do
# ("HTTP/1.1 200 OK", e.g. inside the server's private network).
if printf '%s\n' "$web_page_headers" | grep -Eq '^HTTP/[0-9.]+[[:space:]]+200([[:space:]]|$)'; then
  pass "Public login page returns HTTP 200"
else
  fail "Public login page did not return HTTP 200"
fi

csp_header=$(printf '%s' "$web_page_headers" \
  | grep -i 'content-security-policy' || true)
if [[ -n "$csp_header" ]]; then
  pass "Web sends Content-Security-Policy header"
else
  fail "Web missing Content-Security-Policy header"
fi

xfo_header=$(printf '%s' "$web_page_headers" \
  | grep -i 'x-frame-options' || true)
if [[ -n "$xfo_header" ]]; then
  pass "Web sends X-Frame-Options header"
else
  fail "Web missing X-Frame-Options header"
fi

# Verify powered-by is disabled
powered_by=$(printf '%s' "$web_page_headers" \
  | grep -i 'x-powered-by' || true)
if [[ -z "$powered_by" ]]; then
  pass "X-Powered-By header suppressed"
else
  fail "X-Powered-By header present (poweredByHeader should be false)"
fi

# ── 2. API private access ───────────────────────────────────────────
echo ""
echo "API service"

if [[ -n "$API_PRIVATE_URL" ]]; then
  api_status=$(http_status 10 "${API_PRIVATE_URL%/}/api/health/ready")
  if [[ "$api_status" == "200" ]]; then
    pass "API readiness returns HTTP 200 (private URL)"
  else
    fail "API readiness returned HTTP $api_status (expected 200)"
  fi

  # API liveness (lighter check)
  api_live=$(http_status 5 "${API_PRIVATE_URL%/}/api/health/live")
  if [[ "$api_live" == "200" ]]; then
    pass "API liveness returns HTTP 200"
  else
    fail "API liveness returned HTTP $api_live"
  fi
else
  skip "API private URL not set; skipping API readiness checks"
fi

# ── 3. Browser cannot reach API directly ─────────────────────────────
echo ""
echo "Trust boundary: API not browser-addressable"

# An external HTTP probe cannot prove that a separate Railway API service has
# no public domain. Never report this unverified trust boundary as a pass.
# On a single server the question is answerable: nothing but 80/443 (and SSH)
# may accept a connection from outside.
if [[ -n "$PROBE_HOST" ]] && ! command -v nc >/dev/null 2>&1; then
  skip "PROBE_HOST set but nc is not installed; port probes skipped"
elif [[ -n "$PROBE_HOST" ]]; then
  for port in 4002 5432 8000 8787 2019; do
    if nc -z -w 5 "$PROBE_HOST" "$port" >/dev/null 2>&1; then
      fail "Port ${port} on ${PROBE_HOST} accepts connections from outside"
    else
      pass "Port ${port} on ${PROBE_HOST} refuses connections from outside"
    fi
  done
else
  skip "PROBE_HOST not set; verify the API and Worker have no public address"
fi

# ── 4. Disabled capabilities ─────────────────────────────────────────
echo ""
echo "Disabled capabilities"

if [[ -n "$API_PRIVATE_URL" ]]; then
  # Check Meta write disabled via the capabilities endpoint if it exists
  meta_caps=$(curl -sf --max-time 5 \
    "${API_PRIVATE_URL%/}/api/health/ready" 2>/dev/null || echo "{}")

  # The readiness endpoint reports role and capability info
  if echo "$meta_caps" | grep -qi '"meta_write":\s*false\|meta_write.*disabled'; then
    pass "Meta write reported disabled in readiness"
  else
    skip "Meta write status not exposed in readiness (verify via env contract)"
  fi
else
  skip "Cannot verify disabled capabilities without API private URL"
fi

# ── 5. Session cookies are host-only ────────────────────────────────
echo ""
echo "Cookies"

# NextAuth issues its CSRF and callback cookies before any login. None may
# carry a Domain attribute: a host-only cookie never reaches a sibling
# subdomain (another product on the same parent domain).
cookie_headers=$( {
  curl -sS -D - -o /dev/null --max-time 10 "${WEB_URL%/}/api/auth/csrf" 2>/dev/null || true
  curl -sS -D - -o /dev/null --max-time 10 "${WEB_URL%/}/auth/login" 2>/dev/null || true
} | grep -i '^set-cookie:' || true)
if [[ -z "$cookie_headers" ]]; then
  skip "No cookies issued before login; check the browser after signing in"
elif printf '%s\n' "$cookie_headers" | grep -qi ';[[:space:]]*domain='; then
  fail "A cookie carries a Domain attribute (must be host-only)"
else
  pass "Cookies issued before login are host-only (no Domain attribute)"
fi

# ── 6. JWKS endpoint ─────────────────────────────────────────────────
echo ""
echo "Delegated identity"

jwks_status=$(http_status 5 "${WEB_URL%/}/.well-known/jwks.json")
if [[ "$jwks_status" == "200" ]]; then
  pass "JWKS endpoint reachable at /.well-known/jwks.json"
else
  fail "JWKS endpoint returned HTTP $jwks_status (expected 200)"
fi

# ── summary ───────────────────────────────────────────────────────────
echo ""
if [[ "$failures" -eq 0 ]]; then
  printf "${GREEN}All live checks passed.${RESET}\n"
else
  printf "${RED}%d live check(s) failed.${RESET}\n" "$failures"
  exit 1
fi
