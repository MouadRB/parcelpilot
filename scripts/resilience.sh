#!/usr/bin/env bash
# Phase 5 - Resilience & fault tolerance tests (spec section 6) + fallbacks.
#
# The spec's tests send bursts of orders that exceed the Phase 5 rate limits,
# so the script first recreates the services with RATE_LIMIT_ENABLED=false,
# then re-enables rate limiting for the final rate-limit test.
# It stops/starts containers: run it on a development stack only (~4 minutes).
source "$(dirname "$0")/lib.sh"
cd "$(dirname "$0")/.."

SERVICES="auth-service customer-service inventory-service order-service payment-service shipping-service notification-service"
metric() { # metric 'promql' -> scalar (0 when empty)
  curl -s "http://localhost:9090/api/v1/query" --data-urlencode "query=$1" | jq -r '.data.result[0].value[1] // "0"' | cut -d. -f1
}
service_metric() { # service_metric service port 'regex' -> sum of matching samples
  $COMPOSE exec -T "$1" node -e "fetch('http://127.0.0.1:$2/metrics').then(r=>r.text()).then(t=>console.log(t))" 2>/dev/null |
    { grep -E "$3" || true; } | awk '{s+=$NF} END {printf "%d", s}'
}
circuit_state() { api GET /api/resilience "$ADMIN"; jq -r '.circuitBreakers[] | select(.service == "payment-service") | .state' <<<"$BODY"; }
circuit_is() { [[ "$(circuit_state)" == "$1" ]]; }
place_order() { # place_order TOKEN CORRELATION_ID [QUANTITY] -> sets STATUS/BODY and ELAPSED (ms)
  local started=$(date +%s%3N)
  api POST /api/orders "$1" "{\"items\":[{\"productId\":\"$KEYBOARD\",\"quantity\":${3:-1}}]}" -H "X-Correlation-ID: $2"
  ELAPSED=$(( $(date +%s%3N) - started ))
}
set_chaos() { api PUT /api/payments/chaos "$ADMIN" "{\"failureRate\":$1,\"delayMs\":$2}"; }
# waits for CLOSED; in HALF_OPEN the next order is the test request that closes the circuit
ensure_circuit_closed() {
  local deadline=$((SECONDS + 60))
  until circuit_is CLOSED; do
    ((SECONDS < deadline)) || return 1
    circuit_is HALF_OPEN && place_order "$CUSTOMER" "probe-$SECONDS"
    sleep 2
  done
}

section "Setup: rate limiting disabled for the burst tests"
RATE_LIMIT_ENABLED=false $COMPOSE up -d $SERVICES >/dev/null 2>&1
for s in $SERVICES; do wait_healthy "$s"; done
wait_gateway_ready
info "services recreated with RATE_LIMIT_ENABLED=false"
ADMIN=$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")
read -r CUSTOMER CUSTOMER_ID _ < <(register_customer)
KEYBOARD=$(product_id "$CUSTOMER" KEYBOARD-MECH)
api PATCH "/api/products/$KEYBOARD/stock" "$ADMIN" '{"set":5000}'
set_chaos 0 0

# ------------------------------------------------------------------------------
section "Test 1 - Circuit breaker (Order -> Payment)"
OK=0
for i in $(seq 1 10); do place_order "$CUSTOMER" "cb-ok-$i"; [[ "$STATUS" == "201" ]] && OK=$((OK + 1)); done
check "10 successful orders" "$OK" "10"
check "circuit is CLOSED" "$(circuit_state)" "CLOSED"

$COMPOSE stop payment-service >/dev/null 2>&1
info "payment-service stopped"
PENDING_ORDERS=()
OPENED_AT=""
for i in $(seq 1 20); do
  place_order "$CUSTOMER" "cb-down-$i"
  [[ "$STATUS" == "202" ]] && PENDING_ORDERS+=("$(jq -r .id <<<"$BODY")")
  state=$(circuit_state)
  info "order $i -> HTTP $STATUS ($(jq -r .status <<<"$BODY")) in ${ELAPSED}ms, circuit $state"
  if [[ "$state" == "OPEN" && -z "$OPENED_AT" ]]; then OPENED_AT=$i; fi
  if [[ -n "$OPENED_AT" && $i -ge $((OPENED_AT + 3)) ]]; then break; fi
done
[[ -n "$OPENED_AT" ]] && pass "circuit OPENED after >50% failures (order $OPENED_AT)" || fail "circuit never opened"
check "fallback: orders accepted as PENDING_PAYMENT (HTTP 202)" "$([[ ${#PENDING_ORDERS[@]} -ge 3 ]] && echo yes)" "yes"
place_order "$CUSTOMER" "cb-fast-fail"
((ELAPSED < 1000)) && pass "circuit OPEN: request fails fast in ${ELAPSED}ms (< 1s) with fallback" || fail "fail-fast took ${ELAPSED}ms"
check "  ... and the order is PENDING_PAYMENT" "$(jq -r .status <<<"$BODY")" "PENDING_PAYMENT"
CANCEL_ME=$(jq -r .id <<<"$BODY")
check "circuit_breaker_state metric = 1 (OPEN)" "$(service_metric order-service 3003 '^circuit_breaker_state\{.*service="payment-service"')" "1"
check "circuit_breaker_rejected_total > 0" "$( (( $(service_metric order-service 3003 '^circuit_breaker_rejected_total\{.*service="payment-service"') > 0 )) && echo yes)" "yes"

api POST "/api/orders/$CANCEL_ME/cancel" "$CUSTOMER" '{"reason":"cancel while payment is pending"}'
check "a PENDING_PAYMENT order can be cancelled" "$STATUS:$(jq -r .status <<<"$BODY")" "200:CANCELLED"

info "waiting 30s for the reset timeout..."
wait_for "circuit goes HALF_OPEN after 30 seconds" 45 circuit_is HALF_OPEN
$COMPOSE start payment-service >/dev/null 2>&1
wait_healthy payment-service; wait_gateway_ready
info "payment-service restarted"
place_order "$CUSTOMER" "cb-recovered"
check "next request succeeds (test request in HALF_OPEN)" "$STATUS" "201"
check "circuit CLOSED again" "$(circuit_state)" "CLOSED"
all_pending_paid() {
  for id in "${PENDING_ORDERS[@]}"; do
    api GET "/api/orders/$id" "$CUSTOMER"
    [[ "$(jq -r .status <<<"$BODY")" =~ ^(PAID|SHIPPED|DELIVERED)$ ]] || return 1
  done
}
wait_for "queued payments processed: ${#PENDING_ORDERS[@]} PENDING_PAYMENT orders become PAID/SHIPPED" 60 all_pending_paid
refunded() { api GET "/api/payments/order/$CANCEL_ME" "$ADMIN"; [[ "$(jq -r .status <<<"$BODY")" == "REFUNDED" ]]; }
wait_for "the deferred payment of the cancelled order is refunded automatically" 60 refunded

# ------------------------------------------------------------------------------
section "Test 2 - Retry with exponential backoff (50% payment failures)"
RETRIES_BEFORE=$(service_metric order-service 3003 '^retry_attempts_total\{.*service="payment-service"')
set_chaos 0.5 0
ACCEPTED=0; ERRORS=0
for i in $(seq 1 20); do
  place_order "$CUSTOMER" "retry-$i"
  case "$STATUS" in 201|202) ACCEPTED=$((ACCEPTED + 1)) ;; *) ERRORS=$((ERRORS + 1)) ;; esac
done
set_chaos 0 0
RETRIES_AFTER=$(service_metric order-service 3003 '^retry_attempts_total\{.*service="payment-service"')
info "retry attempts: $((RETRIES_AFTER - RETRIES_BEFORE))"
check "failed calls were retried automatically" "$( ((RETRIES_AFTER > RETRIES_BEFORE)) && echo yes)" "yes"
check "all 20 orders accepted despite 50% failures (no error returned)" "$ACCEPTED" "20"
SUCCEEDED_AFTER_RETRY=$($COMPOSE logs --no-log-prefix --since 5m order-service 2>/dev/null |
  jq -r 'select(.eventType == "http.client.retry" and .targetService == "payment-service") | .correlationId' 2>/dev/null | sort -u | grep -c '^retry-' || true)
info "$SUCCEEDED_AFTER_RETRY orders needed retries (exponential backoff 1s/2s/4s with +/-30% jitter)"
check "some requests succeeded after 2-3 attempts" "$( ((SUCCEEDED_AFTER_RETRY > 0)) && echo yes)" "yes"
info "waiting for the circuit to be CLOSED before the next test"
wait_for "circuit CLOSED" 70 ensure_circuit_closed

# ------------------------------------------------------------------------------
section "Test 3 - Timeout (payment answers after 10s, timeout is 5s)"
TIMEOUTS_BEFORE=$(service_metric order-service 3003 '^timeout_errors_total\{.*service="payment-service"')
set_chaos 0 10000
place_order "$CUSTOMER" "timeout-test-1"
ORDER_STATUS=$STATUS; ORDER_BODY=$BODY
set_chaos 0 0
STATUS=$ORDER_STATUS; BODY=$ORDER_BODY
TIMEOUTS_AFTER=$(service_metric order-service 3003 '^timeout_errors_total\{.*service="payment-service"')
info "order answered HTTP $STATUS ($(jq -r .status <<<"$BODY")) after ${ELAPSED}ms"
check "payment calls timed out (timeout_errors_total increased)" "$( ((TIMEOUTS_AFTER > TIMEOUTS_BEFORE)) && echo yes)" "yes"
TIMEOUT_LOG=$($COMPOSE logs --no-log-prefix --since 2m order-service 2>/dev/null | grep '"correlationId":"timeout-test-1"' | grep -c 'did not respond within 5000ms' || true)
check "logs show the 5000ms timeout per attempt" "$( ((TIMEOUT_LOG > 0)) && echo yes)" "yes"
check "no indefinite waiting (bounded by timeouts + backoff)" "$( ((ELAPSED < 40000)) && echo yes)" "yes"
check "order still completes (idempotent payment replay or fallback)" "$( [[ "$STATUS" == "201" || "$STATUS" == "202" ]] && echo yes)" "yes"

# ------------------------------------------------------------------------------
section "Test 4 - Fallback: Notification Service down"
$COMPOSE stop notification-service >/dev/null 2>&1
info "notification-service stopped"
place_order "$CUSTOMER" "fallback-notification"
check "order succeeds despite the notification failure" "$STATUS" "201"
NOTIFY_ORDER=$(jq -r .id <<<"$BODY")
queued() {
  local mode; api GET /api/resilience "$ADMIN"; mode=$(jq -r .communicationMode <<<"$BODY")
  local queue=$([[ "$mode" == "sync" ]] && echo notification.requests || echo notification-service.events)
  (( $(curl -s -u ecommerce:ecommerce "http://localhost:15672/api/queues/%2F/$queue" | jq '.messages // 0') > 0 ))
}
wait_for "notification queued for later (RabbitMQ queue not empty)" 30 queued
$COMPOSE start notification-service >/dev/null 2>&1
wait_healthy notification-service; wait_gateway_ready
delivered() { api GET "/api/notifications?orderId=$NOTIFY_ORDER" "$ADMIN"; (( $(jq '.data | length' <<<"$BODY") > 0 )); }
wait_for "queued notifications delivered once the service is back" 60 delivered

# ------------------------------------------------------------------------------
section "Fallback: Customer Service down (cached customer data)"
read -r NEW_CUSTOMER _ _ < <(register_customer)
$COMPOSE stop customer-service >/dev/null 2>&1
info "customer-service stopped"
place_order "$CUSTOMER" "fallback-customer-cached"
check "known customer: order succeeds with cached customer data" "$STATUS" "201"
place_order "$NEW_CUSTOMER" "fallback-customer-uncached"
check "never-seen customer: 503 CUSTOMER_SERVICE_UNAVAILABLE (no cache)" "$STATUS:$(jq -r .error.code <<<"$BODY")" "503:CUSTOMER_SERVICE_UNAVAILABLE"
$COMPOSE start customer-service >/dev/null 2>&1
wait_healthy customer-service; wait_gateway_ready
check "fallback_executions_total{fallback=cached_customer} > 0" "$( (( $(service_metric order-service 3003 'fallback_executions_total\{.*fallback="cached_customer"') > 0 )) && echo yes)" "yes"

# ------------------------------------------------------------------------------
section "Test 5 - Rate limiting (re-enabled)"
$COMPOSE up -d $SERVICES >/dev/null 2>&1
for s in $SERVICES; do wait_healthy "$s"; done
wait_gateway_ready
info "services recreated with rate limiting enabled"
read -r LIMITED _ _ < <(register_customer)
CODES=""
for i in $(seq 1 11); do
  place_order "$LIMITED" "ratelimit-$i"
  CODES="$CODES $STATUS"
  [[ $i == 6 ]] && SIXTH="$STATUS:$(jq -r .error.code <<<"$BODY")"
done
info "HTTP codes:$CODES"
check "6th payment within a minute is refused (5 payments/minute/user)" "$SIXTH" "429:PAYMENT_RATE_LIMITED"
check "11th order within a minute -> HTTP 429 (10 orders/minute/user)" "$STATUS:$(jq -r .error.code <<<"$BODY")" "429:RATE_LIMIT_EXCEEDED"

summary
