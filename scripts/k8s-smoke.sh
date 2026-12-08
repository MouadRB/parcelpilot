#!/usr/bin/env bash
# End-to-end check of a ParcelPilot deployment, through the public storefront only
# (the path a shopper takes): pods, volumes, gateway health, catalog, account, DynamoDB
# cart, order → SHIPPED over RabbitMQ, security settings.
#   ./scripts/k8s-smoke.sh            STOREFRONT=http://localhost:30080 by default (kind)
#   STOREFRONT=http://<load balancer> ./scripts/k8s-smoke.sh   (EKS)
source "$(dirname "$0")/lib.sh"
cd "$(dirname "$0")/.."
source scripts/k8s-lib.sh
STOREFRONT=${STOREFRONT:-http://localhost:30080}
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT
sf() { # sf METHOD PATH [JSON] -> STATUS, BODY (cookie jar keeps the session)
  local args=(-s -o "$JAR.body" -w '%{http_code}' -b "$JAR" -c "$JAR" -X "$1" "$STOREFRONT$2")
  [[ -n "${3:-}" ]] && args+=(-H 'Content-Type: application/json' -d "$3")
  STATUS=$(curl "${args[@]}" || true); BODY=$(cat "$JAR.body" 2>/dev/null || echo '{}')
}

section "Workloads in namespace $NS"
WORKLOADS=("${APP_SERVICES[@]}" "${EDGE_DEPLOYMENTS[@]}")
kc get deployment dynamodb-local >/dev/null 2>&1 && WORKLOADS+=(dynamodb-local) # kind only (EKS uses Amazon DynamoDB)
for deploy in "${WORKLOADS[@]}"; do
  desired=$(kc get deployment "$deploy" -o jsonpath='{.spec.replicas}' 2>/dev/null)
  check "$deploy: $desired/$desired Ready" "$(ready_count "$deploy")" "${desired:-?}"
done
for sts in postgres rabbitmq; do check "$sts StatefulSet Ready" "$(kc get statefulset "$sts" -o jsonpath='{.status.readyReplicas}')" "1"; done
check "persistent volumes Bound" "$(kc get pvc -o jsonpath='{.items[*].status.phase}' | tr ' ' '\n' | sort -u)" "Bound"
check "storefront HPA 2-5 replicas" "$(kc get hpa storefront -o jsonpath='{.spec.minReplicas}-{.spec.maxReplicas}')" "2-5"
check "7 databases on the single PostgreSQL" \
  "$(kc exec statefulset/postgres -- sh -c 'psql -U "$POSTGRES_USER" -d postgres -Atc "select count(*) from pg_database where datname in (\$\$auth\$\$,\$\$customers\$\$,\$\$inventory\$\$,\$\$orders\$\$,\$\$payments\$\$,\$\$shipping\$\$,\$\$notifications\$\$)"')" "7"

section "Security"
check "microservices run as non-root with a read-only root filesystem" \
  "$(kc get deploy -l tier=backend -o json | jq -r '[.items[] | .spec.template.spec.securityContext.runAsNonRoot == true and .spec.template.spec.containers[0].securityContext.readOnlyRootFilesystem == true] | all')" "true"
check "storefront runs as non-root (uid 1001)" "$(kc get deploy storefront -o jsonpath='{.spec.template.spec.securityContext.runAsUser}')" "1001"
check "API gateway is internal (ClusterIP)" "$(kc get svc api-gateway -o jsonpath='{.spec.type}')" "ClusterIP"
check "secrets come from the generated Secret (no plain values in the ConfigMap)" \
  "$(kc get configmap app-config -o json | jq -r '.data | keys[] | select(test("PASSWORD|SECRET|API_KEY"))' | wc -l)" "0"

section "Internal API gateway"
HEALTH=$(kc exec deploy/api-gateway -- wget -qO- http://127.0.0.1:8080/health 2>/dev/null || echo '{}')
check "gateway aggregates the readiness of the 8 services" "$(jq -r '.status + ":" + (.summary.up|tostring)' <<<"$HEALTH")" "UP:8"

section "Storefront (public entry point) $STOREFRONT"
sf GET /;                  check "home page renders" "$STATUS" "200"
sf GET /healthz;           check "probe endpoint /healthz" "$STATUS:$(jq -r .status <<<"$BODY")" "200:UP"
sf GET "/api/catalog/products?limit=100"
check "live catalog through storefront → gateway → inventory" "$STATUS:$(jq '.data | length' <<<"$BODY")" "200:8"
MOUSE=$(jq -r '.data[] | select(.sku=="MOUSE-WL") | .id' <<<"$BODY")
EMAIL="k8s.$(date +%s)@example.com"
sf POST /api/session/register "{\"email\":\"$EMAIL\",\"password\":\"Desk2026ok\",\"firstName\":\"Kube\",\"lastName\":\"Tester\",\"address\":{\"street\":\"1 Cluster Way\",\"city\":\"Constantine\",\"postalCode\":\"25000\",\"country\":\"Algeria\"}}"
check "register (auth-service → customer-service), session cookies set" "$STATUS:$(grep -c pp_at "$JAR")" "201:1"
sf PUT /api/carts/me "{\"items\":[{\"productId\":\"$MOUSE\",\"quantity\":2}]}"
check "cart saved by cart-service in DynamoDB" "$STATUS:$(jq -r '.items[0].quantity' <<<"$BODY")" "200:2"
sf POST /api/orders "{\"items\":[{\"productId\":\"$MOUSE\",\"quantity\":2}],\"shippingAddress\":{\"street\":\"1 Cluster Way\",\"city\":\"Constantine\",\"postalCode\":\"25000\",\"country\":\"Algeria\"},\"paymentMethod\":{\"type\":\"card\",\"token\":\"tok_visa\"}}"
ORDER=$(jq -r .id <<<"$BODY")
check "order placed and paid (order → customer, inventory, payment)" "$STATUS:$(jq -r .status <<<"$BODY")" "201:PAID"
shipped() { sf GET "/api/orders/$ORDER"; [[ "$(jq -r .status <<<"$BODY")" == SHIPPED ]]; }
wait_for "order SHIPPED through RabbitMQ events (payment.completed → shipping)" 60 shipped
sf DELETE /api/session;    check "sign out" "$STATUS" "204"
summary
