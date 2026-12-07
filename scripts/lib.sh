#!/usr/bin/env bash
# Shared helpers for the test scripts (requires curl and jq).
set -euo pipefail

GATEWAY="${GATEWAY:-http://localhost:8080}"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@ecommerce.local}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-Admin@12345}"
STAFF_EMAIL="${STAFF_EMAIL:-staff@ecommerce.local}"
STAFF_PASSWORD="${STAFF_PASSWORD:-Staff@12345}"
COMPOSE="${COMPOSE:-docker compose}"

PASSED=0
FAILED=0
GREEN=$'\e[32m'; RED=$'\e[31m'; YELLOW=$'\e[33m'; BOLD=$'\e[1m'; RESET=$'\e[0m'

section() { printf '\n%s== %s ==%s\n' "$BOLD" "$1" "$RESET"; }
info() { printf '   %s%s%s\n' "$YELLOW" "$1" "$RESET"; }
pass() { PASSED=$((PASSED + 1)); printf '  %s✔%s %s\n' "$GREEN" "$RESET" "$1"; }
fail() { FAILED=$((FAILED + 1)); printf '  %s✘ %s%s\n' "$RED" "$1" "$RESET"; }

# check "description" actual expected
check() {
  if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 (expected '$3', got '$2')"; fi
}

# HTTP call: api METHOD PATH [TOKEN] [JSON BODY] [EXTRA CURL ARGS...]
# Sets $STATUS (HTTP code) and $BODY (response body).
api() {
  local method=$1 path=$2 token=${3:-} body=${4:-}
  shift $(( $# < 4 ? $# : 4 ))
  local args=(-s -o /tmp/ecom_body.$$ -w '%{http_code}' -X "$method" "$GATEWAY$path")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$body" ]] && args+=(-H 'Content-Type: application/json' -d "$body")
  STATUS=$(curl "${args[@]}" "$@" || true)
  BODY=$(cat /tmp/ecom_body.$$ 2>/dev/null || echo '{}')
  rm -f /tmp/ecom_body.$$
}

login() {
  api POST /auth/login "" "{\"email\":\"$1\",\"password\":\"$2\"}"
  [[ "$STATUS" == "200" ]] || { echo "login failed for $1: $STATUS $BODY" >&2; exit 1; }
  jq -r .accessToken <<<"$BODY"
}

# register_customer -> prints "token customerId refreshToken"
register_customer() {
  local email="customer.$(date +%s%N)@example.com"
  api POST /auth/register "" "{\"email\":\"$email\",\"password\":\"Passw0rd!\",\"firstName\":\"Test\",\"lastName\":\"Customer\",\"phone\":\"+33611223344\",\"address\":{\"street\":\"10 avenue des Tests\",\"city\":\"Lyon\",\"postalCode\":\"69001\",\"country\":\"France\"}}"
  [[ "$STATUS" == "201" ]] || { echo "registration failed: $STATUS $BODY" >&2; exit 1; }
  jq -r '"\(.accessToken) \(.user.customerId) \(.refreshToken)"' <<<"$BODY"
}

product_id() { # product_id TOKEN SKU
  api GET "/api/products?search=$2" "$1"
  jq -r --arg sku "$2" '.data[] | select(.sku == $sku) | .id' <<<"$BODY"
}

# wait_for "description" timeout_seconds command...
wait_for() {
  local description=$1 timeout=$2
  shift 2
  local deadline=$((SECONDS + timeout))
  until "$@" >/dev/null 2>&1; do
    if ((SECONDS >= deadline)); then fail "$description (timed out after ${timeout}s)"; return 0; fi
    sleep 1
  done
  pass "$description"
}

order_status_is() { # order_status_is TOKEN ORDER_ID STATUS
  api GET "/api/orders/$2" "$1"
  [[ "$(jq -r .status <<<"$BODY")" == "$3" ]]
}

wait_healthy() { # wait_healthy service
  local deadline=$((SECONDS + 120))
  until [[ "$($COMPOSE ps --format '{{.Health}}' "$1" 2>/dev/null)" == "healthy" ]]; do
    ((SECONDS < deadline)) || { echo "$1 not healthy" >&2; return 1; }
    sleep 2
  done
}

# After containers are recreated the gateway needs a few seconds to re-resolve their new IPs.
wait_gateway_ready() {
  local deadline=$((SECONDS + 120))
  until [[ "$(curl -s -o /dev/null -w '%{http_code}' "$GATEWAY/health")" == "200" ]]; do
    ((SECONDS < deadline)) || { echo "gateway not ready" >&2; return 1; }
    sleep 2
  done
}

summary() {
  printf '\n%sResult: %s%d passed%s, %s%d failed%s\n' "$BOLD" "$GREEN" "$PASSED" "$RESET" "$RED" "$FAILED" "$RESET"
  ((FAILED == 0))
}
