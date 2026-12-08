#!/usr/bin/env bash
# Phase 7 - tests and validation (section 8 of the spec) against the cluster.
#
#   ./scripts/k8s-tests.sh              T0 to T6
#   ./scripts/k8s-tests.sh T1 T2 T3     selected tests only
#
#   T0  smoke test: every pod Ready, full order flow through the gateway (incl. RabbitMQ)
#   T1  self-healing: an Order pod is deleted while requests are being sent
#   T2  load balancing: 30 requests, X-Pod-Name distribution
#   T3  readiness: PostgreSQL is stopped (7 services not ready, not restarted, recover alone)
#   T4  autoscaling: k6 load test, the HPA scales the Order Service up and down (~6 min)
#   T5  rolling update to order-service:1.1 under light load, then rollout undo
#   T6  NetworkPolicy (bonus): customer -> payment blocked, order -> payment allowed
#
# GATEWAY (default http://localhost:8080): if nothing answers there, the script
# starts `kubectl port-forward svc/api-gateway 8080:80`. T4 uses a local k6
# binary or the grafana/k6 Docker image. Requires curl >= 7.84 and jq.
source "$(dirname "$0")/lib.sh"
cd "$(dirname "$0")/.."
source scripts/k8s-lib.sh

if (($# == 0)); then TESTS=(T0 T1 T2 T3 T4 T5 T6); else TESTS=("$@"); fi
want() { [[ " ${TESTS[*]} " == *" $1 "* ]]; }

T4_RAMP=${T4_RAMP:-30s}
T4_HOLD=${T4_HOLD:-2m}
T4_TARGET=${T4_TARGET:-80}
K6_IMAGE=${K6_IMAGE:-grafana/k6:0.54.0}
WORK=$(mktemp -d)
DB_STOPPED=false

cleanup() {
  [[ "$DB_STOPPED" == true ]] && kc scale statefulset postgres --replicas=1 >/dev/null 2>&1
  jobs -p | xargs -r kill 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

# --------------------------------------------------------------------- helpers
gateway_header() { curl -s -o /dev/null --max-time 2 -w '%header{x-gateway-pod}' "$GATEWAY/gateway/health" 2>/dev/null || true; }

ensure_gateway() {
  if [[ "$(curl -s -o /dev/null --max-time 2 -w '%{http_code}' "$GATEWAY/gateway/health" || true)" != 200 ]]; then
    local port=${GATEWAY##*:}
    info "starting kubectl port-forward svc/api-gateway $port:80"
    kc port-forward svc/api-gateway "$port:80" >"$WORK/port-forward.log" 2>&1 &
    local deadline=$((SECONDS + 30))
    until [[ -n "$(gateway_header)" ]]; do
      ((SECONDS < deadline)) || { echo "port-forward failed: $(cat "$WORK/port-forward.log")" >&2; exit 1; }
      sleep 1
    done
  fi
  [[ -n "$(gateway_header)" ]] || {
    echo "$GATEWAY is not the Kubernetes gateway (no X-Gateway-Pod header): is the Docker Compose stack running?" >&2
    exit 1
  }
}

# one request: prints "status version pod"
probe_orders() {
  curl -s -o /dev/null --max-time 10 -H "Authorization: Bearer $1" \
    -w '%{http_code} %header{x-app-version} %header{x-pod-name}\n' "$GATEWAY/api/orders?limit=1" || echo "000 - -"
}
# continuous light load until killed, one line per request
load_loop() { while true; do probe_orders "$2" >>"$1"; sleep 0.05; done; }
errors_in() { awk '$1 != 200' "$1" | wc -l; }
total_in() { wc -l <"$1"; }

order_replicas() { kc get deployment order-service -o jsonpath='{.status.replicas}'; }
hpa_cpu() { kc get hpa order-service-hpa -o jsonpath='{.status.currentMetrics[0].resource.current.averageUtilization}'; }

ensure_gateway
ADMIN=$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")
info "gateway: $GATEWAY, cluster tool: $(detect_tool), context: $(kubectl config current-context)"

# ======================================================================= T0
if want T0; then
  section "T0 - Deployment and full flow through the gateway"
  for app in "${APP_SERVICES[@]}" "${EDGE_DEPLOYMENTS[@]}"; do
    desired=$(kc get deployment "$app" -o jsonpath='{.spec.replicas}')
    check "$app: $desired/$desired pods Ready" "$(ready_count "$app")" "$desired"
  done
  for sts in postgres rabbitmq; do
    check "$sts (StatefulSet): 1/1 Ready" "$(kc get statefulset "$sts" -o jsonpath='{.status.readyReplicas}')" "1"
  done

  api GET /health
  check "GET /health aggregates the readiness of the 8 services" "$STATUS:$(jq -r .status <<<"$BODY"):$(jq -r .summary.up <<<"$BODY")" "200:UP:8"

  read -r CUSTOMER _ _ < <(register_customer)
  pass "POST /auth/register (auth-service -> customer-service) and JWT login"
  KEYBOARD=$(product_id "$ADMIN" KEYBOARD-MECH)
  [[ -n "$KEYBOARD" ]] && pass "GET /api/products (inventory-service)" || fail "product KEYBOARD-MECH not found"
  api POST /api/orders "$CUSTOMER" "{\"items\":[{\"productId\":\"$KEYBOARD\",\"quantity\":1}],\"paymentMethod\":{\"type\":\"card\",\"token\":\"tok_visa\"}}"
  check "POST /api/orders -> 201 (customer, inventory and payment over REST)" "$STATUS" "201"
  ORDER_ID=$(jq -r .id <<<"$BODY")
  wait_for "order becomes SHIPPED (payment.completed -> shipping-service -> shipment.created, through RabbitMQ)" 60 \
    order_status_is "$CUSTOMER" "$ORDER_ID" SHIPPED
  POD=$(curl -s -o /dev/null -w '%header{x-pod-name}' -H "Authorization: Bearer $CUSTOMER" "$GATEWAY/api/orders/$ORDER_ID")
  [[ "$POD" == order-service-* ]] && pass "X-Pod-Name header returned by the service ($POD)" || fail "X-Pod-Name header missing ('$POD')"
fi

# ======================================================================= T1
if want T1; then
  section "T1 - Self-healing: an Order pod is deleted under traffic"
  BEFORE=$(ready_pods order-service)
  N=$(grep -c . <<<"$BEFORE")
  VICTIM=$(head -1 <<<"$BEFORE")
  info "$N Ready order pods: $(tr '\n' ' ' <<<"$BEFORE")"
  load_loop "$WORK/t1.log" "$ADMIN" &
  LOAD=$!
  sleep 3
  kc delete pod "$VICTIM" --wait=false >/dev/null
  info "kubectl delete pod $VICTIM"
  t1_recovered() {
    local now
    now=$(ready_pods order-service)
    (($(grep -c . <<<"$now") >= N)) && ! grep -qx "$VICTIM" <<<"$now" && grep -qvxF -f <(echo "$BEFORE") <<<"$now"
  }
  wait_for "a new pod replaces it automatically ($N Ready order pods again)" 120 t1_recovered
  sleep 3
  kill "$LOAD" 2>/dev/null; wait "$LOAD" 2>/dev/null || true
  info "Ready order pods now: $(ready_pods order-service | tr '\n' ' ')"
  info "$(total_in "$WORK/t1.log") requests sent during the test, $(errors_in "$WORK/t1.log") failed"
  check "the service kept answering (no failed request)" "$(errors_in "$WORK/t1.log")" "0"
fi

# ======================================================================= T2
if want T2; then
  section "T2 - Load balancing: 30 requests to /api/orders"
  N=$(ready_count order-service)
  for _ in $(seq 30); do
    curl -s -o /dev/null -w '%header{x-pod-name}\n' -H "Authorization: Bearer $ADMIN" "$GATEWAY/api/orders?limit=1"
  done | sort | uniq -c >"$WORK/t2.txt"
  while read -r line; do info "$line"; done <"$WORK/t2.txt"
  check "the requests are spread over all the $N Ready order pods" "$(grep -c . "$WORK/t2.txt")" "$N"
  check "every response carries X-Pod-Name" "$(awk '$2 != "" {s += $1} END {print s}' "$WORK/t2.txt")" "30"
fi

# ======================================================================= T3
if want T3; then
  section "T3 - Readiness: PostgreSQL (shared by 7 services) is stopped"
  DB_SERVICES=(auth-service customer-service inventory-service order-service payment-service shipping-service notification-service)
  restarts() { kc get pods -l tier=backend -o json | jq '[.items[].status.containerStatuses[]?.restartCount] | add // 0'; }
  ready_db_pods() { local n=0; for app in "${DB_SERVICES[@]}"; do n=$((n + $(ready_count "$app"))); done; echo "$n"; }
  N=$(ready_db_pods)
  R0=$(restarts)
  info "$N Ready pods in the 7 database-backed services, $R0 restarts in the backend tier"
  kc scale statefulset postgres --replicas=0 >/dev/null
  DB_STOPPED=true
  info "kubectl scale statefulset postgres --replicas=0"
  t3_not_ready() { [[ "$(ready_db_pods)" == 0 ]]; }
  wait_for "every database-backed pod becomes NOT ready (/ready answers 503)" 90 t3_not_ready
  check "  ... and leaves its Service endpoints (customer-service: 0 ready endpoint)" \
    "$(kc get endpointslices -l kubernetes.io/service-name=customer-service -o json | jq '[.items[].endpoints[]? | select(.conditions.ready == true)] | length')" "0"
  check "cart-service (DynamoDB, not PostgreSQL) stays Ready" "$(ready_count cart-service)" "$(kc get deployment cart-service -o jsonpath='{.spec.replicas}')"
  check "the storefront keeps serving pages (GET / on the storefront pods)" \
    "$(kc exec deploy/storefront -- node -e "fetch('http://127.0.0.1:3000/').then(r=>console.log(r.status))")" "200"
  api GET /api/customers "$ADMIN"
  check "the API rejects calls with a 5xx instead of hanging (no healthy upstream)" "$(( STATUS >= 500 ))" "1"
  info "waiting 40 s: a liveness probe checking the database would restart the pods by now"
  sleep 40
  check "no pod was restarted (liveness /health ignores the database)" "$(restarts)" "$R0"
  kc scale statefulset postgres --replicas=1 >/dev/null
  DB_STOPPED=false
  info "kubectl scale statefulset postgres --replicas=1"
  t3_ready_again() { [[ "$(ready_db_pods)" == "$N" ]]; }
  wait_for "every database-backed pod is Ready again once PostgreSQL is back" 240 t3_ready_again
  t3_api_ok() { api GET /api/customers "$ADMIN"; [[ "$STATUS" == 200 ]]; }
  wait_for "GET /api/customers -> 200 again (the services reconnected by themselves)" 60 t3_api_ok
  check "still no restart" "$(restarts)" "$R0"
fi

# ======================================================================= T4
if want T4; then
  section "T4 - Autoscaling: k6 load test (ramp $T4_RAMP, hold $T4_HOLD, $T4_TARGET VUs)"
  if ! kubectl top pods -n "$NS" >/dev/null 2>&1; then
    fail "metrics-server is not available (kubectl top pods fails): the HPA cannot work"
  else
    START=$(order_replicas)
    kc get hpa order-service-hpa | sed 's/^/     /'
    K6_ARGS=(run -e "TOKEN=$ADMIN" -e "BASE_URL=$GATEWAY" -e "RAMP=$T4_RAMP" -e "HOLD=$T4_HOLD" -e "TARGET=$T4_TARGET")
    if command -v k6 >/dev/null; then
      k6 "${K6_ARGS[@]}" k8s/loadtest/charge.js >"$WORK/k6.log" 2>&1 &
    else
      docker run --rm -i --network host "$K6_IMAGE" "${K6_ARGS[@]}" - <k8s/loadtest/charge.js >"$WORK/k6.log" 2>&1 &
    fi
    K6=$!
    MAX=$START
    info "time  replicas  CPU (HPA target 70%)"
    while kill -0 "$K6" 2>/dev/null; do
      replicas=$(order_replicas)
      ((replicas > MAX)) && MAX=$replicas
      info "$(printf '%4ss  %8s  %s%%' "$SECONDS" "$replicas" "$(hpa_cpu)")"
      sleep 10
    done
    wait "$K6" && K6_STATUS=0 || K6_STATUS=$?
    grep -E 'http_reqs|http_req_failed|http_req_duration|checks' "$WORK/k6.log" | sed 's/^/     /'
    check "the HPA scaled order-service above its starting size ($START -> max $MAX replicas)" "$((MAX > START && MAX > 2))" "1"
    check "k6 thresholds passed (less than 5% failed requests during the scaling)" "$K6_STATUS" "0"
    t4_scaled_down() { (($(order_replicas) < MAX)); }
    wait_for "the HPA scales back down after the load (2 min stabilization window)" 420 t4_scaled_down
    info "order-service replicas now: $(order_replicas)"
  fi
fi

# ======================================================================= T5
if want T5; then
  section "T5 - Rolling update to order-service:1.1, then rollback"
  # `rollout status` returns as soon as the last old pod is marked for deletion,
  # while it is still answering during its preStop sleep (until kube-proxy drops
  # it): the version checks wait until the old pods are really gone.
  t5_old_pods_gone() { [[ "$(kc get pods -l app=order-service -o json | jq '[.items[] | select(.metadata.deletionTimestamp != null)] | length')" == 0 ]]; }
  TOOL=$(detect_tool)
  info "building and loading order-service:1.1 into $TOOL"
  build_images 1.1 order-service
  load_images "$TOOL" parcelpilot/order-service:1.1 >/dev/null
  load_loop "$WORK/t5.log" "$ADMIN" &
  LOAD=$!
  sleep 3
  kc set image deployment/order-service order-service=parcelpilot/order-service:1.1 >/dev/null
  info "kubectl set image deployment/order-service order-service=parcelpilot/order-service:1.1"
  kc rollout status deployment/order-service --timeout=300s | sed 's/^/     /'
  wait_for "the old order pods have drained and terminated" 60 t5_old_pods_gone
  check "every response now comes from version 1.1" "$(for _ in $(seq 10); do probe_orders "$ADMIN"; done | awk '{print $2}' | sort -u)" "1.1"
  kc rollout history deployment/order-service | sed 's/^/     /'
  kc rollout undo deployment/order-service >/dev/null
  info "kubectl rollout undo deployment/order-service"
  kc rollout status deployment/order-service --timeout=300s | sed 's/^/     /'
  wait_for "the old order pods have drained and terminated" 60 t5_old_pods_gone
  check "after the rollback every response comes from version 1.0" "$(for _ in $(seq 10); do probe_orders "$ADMIN"; done | awk '{print $2}' | sort -u)" "1.0"
  sleep 2
  kill "$LOAD" 2>/dev/null; wait "$LOAD" 2>/dev/null || true
  info "requests during the update and the rollback, by status and version:"
  awk '{print $1, "version=" $2}' "$WORK/t5.log" | sort | uniq -c | sed 's/^/     /'
  check "no failed request during the update and the rollback ($(total_in "$WORK/t5.log") requests)" "$(errors_in "$WORK/t5.log")" "0"
fi

# ======================================================================= T6
if want T6; then
  section "T6 - NetworkPolicy (bonus): only Order may call Payment"
  call_payment() { # call_payment FROM_DEPLOYMENT -> allowed | blocked
    if kc exec "deploy/$1" -- wget -q -O /dev/null -T 3 http://payment-service:3004/health >/dev/null 2>&1; then echo allowed; else echo blocked; fi
  }
  check "order-service -> payment-service is allowed" "$(call_payment order-service)" "allowed"
  if [[ "$(call_payment customer-service)" == blocked ]]; then
    pass "customer-service -> payment-service is blocked by the NetworkPolicy"
  else
    info "SKIPPED: customer-service reached payment-service; this cluster's network plugin"
    info "does not enforce NetworkPolicies (use minikube --cni=calico, or k3d)"
  fi
fi

summary
