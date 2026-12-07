#!/usr/bin/env bash
# End-to-end tests through the API gateway: Phases 1, 2, 3, 4 and 6.
# Usage: ./scripts/e2e.sh        (stack running: docker compose up -d)
source "$(dirname "$0")/lib.sh"

section "Phase 3 - API gateway"
api GET /health
check "GET /health aggregates the health of all services" "$STATUS" "200"
check "  aggregated status is UP" "$(jq -r .status <<<"$BODY")" "UP"
check "  8 services reported" "$(jq -r '.summary.total' <<<"$BODY")" "8"

HEADERS=$(curl -s -D - -o /dev/null -H 'X-Correlation-ID: e2e-correlation-1' "$GATEWAY/health")
check "Incoming X-Correlation-ID is echoed back" "$(grep -i '^x-correlation-id' <<<"$HEADERS" | tr -d '\r' | awk '{print $2}')" "e2e-correlation-1"
HEADERS=$(curl -s -D - -o /dev/null "$GATEWAY/health")
GENERATED=$(grep -i '^x-correlation-id' <<<"$HEADERS" | tr -d '\r' | awk '{print $2}')
[[ "$GENERATED" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] && pass "A UUID correlation id is generated when missing" || fail "generated correlation id: '$GENERATED'"

HEADERS=$(curl -s -D - -o /dev/null -X OPTIONS -H 'Origin: http://localhost:5173' -H 'Access-Control-Request-Method: POST' "$GATEWAY/api/orders")
check "CORS preflight answered by the gateway (204)" "$(head -1 <<<"$HEADERS" | awk '{print $2}')" "204"
check "  allowed origin echoed" "$(grep -i '^access-control-allow-origin' <<<"$HEADERS" | tr -d '\r' | awk '{print $2}')" "http://localhost:5173"
HEADERS=$(curl -s -D - -o /dev/null -X OPTIONS -H 'Origin: http://evil.example.com' "$GATEWAY/api/orders")
grep -qi '^access-control-allow-origin' <<<"$HEADERS" && fail "Unknown origin must not be allowed" || pass "Unknown origins get no CORS allowance"

api GET /api/does-not-exist
check "Unknown route -> JSON 404" "$STATUS:$(jq -r .error.code <<<"$BODY")" "404:ROUTE_NOT_FOUND"
api GET /internal/customers/00000000-0000-0000-0000-000000000000
check "Service-to-service /internal endpoints are not exposed" "$STATUS" "404"

section "Phase 4 - Authentication"
api GET /api/orders
check "GET /api/orders without token -> 401" "$STATUS:$(jq -r .error.code <<<"$BODY")" "401:UNAUTHORIZED"
api GET /api/orders "not.a.valid.token"
check "Invalid token -> 401 at the gateway" "$STATUS" "401"
api POST /auth/login "" '{"email":"admin@ecommerce.local","password":"wrong-password"}'
check "Wrong password -> 401 INVALID_CREDENTIALS" "$STATUS:$(jq -r .error.code <<<"$BODY")" "401:INVALID_CREDENTIALS"
api POST /auth/register "" '{"email":"bad","password":"short"}'
check "Registration input is validated (400)" "$STATUS:$(jq -r .error.code <<<"$BODY")" "400:VALIDATION_ERROR"

ADMIN=$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")
STAFF=$(login "$STAFF_EMAIL" "$STAFF_PASSWORD")
read -r CUSTOMER CUSTOMER_ID REFRESH < <(register_customer)
read -r OTHER OTHER_ID _ < <(register_customer)
pass "POST /auth/login returns JWTs (admin, staff) and POST /auth/register creates customers"

api GET /auth/me "$CUSTOMER"
check "GET /auth/me returns the user context" "$(jq -r '.role' <<<"$BODY"):$(jq -r .customerId <<<"$BODY")" "customer:$CUSTOMER_ID"

api POST /auth/refresh "" "{\"refreshToken\":\"$REFRESH\"}"
check "Refresh token -> new token pair" "$STATUS" "200"
NEW_REFRESH=$(jq -r .refreshToken <<<"$BODY")
[[ "$NEW_REFRESH" != "$REFRESH" ]] && pass "  refresh token is rotated" || fail "refresh token not rotated"
api POST /auth/refresh "" "{\"refreshToken\":\"$REFRESH\"}"
check "Re-using a rotated refresh token is rejected (theft detection)" "$STATUS" "401"
api POST /auth/refresh "" "{\"refreshToken\":\"$NEW_REFRESH\"}"
check "  ... and it revokes the whole token family" "$STATUS" "401"

section "Phase 4 - Authorization (RBAC)"
api GET /api/customers "$CUSTOMER"
check "customer cannot list all customers (403)" "$STATUS" "403"
api GET /api/customers "$STAFF"
check "staff can list customers" "$STATUS" "200"
api GET "/api/customers/$CUSTOMER_ID" "$CUSTOMER"
check "customer can read own profile" "$STATUS" "200"
api GET "/api/customers/$OTHER_ID" "$CUSTOMER"
check "customer cannot read another profile (403)" "$STATUS" "403"
api PATCH "/api/customers/$CUSTOMER_ID" "$CUSTOMER" '{"phone":"+33699887766"}'
check "customer can update own profile" "$STATUS:$(jq -r .phone <<<"$BODY")" "200:+33699887766"
api POST /api/products "$CUSTOMER" '{"sku":"HACK-1","name":"x","price":1,"stock":1}'
check "customer cannot create products (403)" "$STATUS" "403"
api GET /api/users "$STAFF"
check "staff cannot manage users (403)" "$STATUS" "403"
api GET /api/users "$ADMIN"
check "admin can list users" "$STATUS" "200"

section "Phase 1 - CRUD on Customer / Inventory / Order services"
SKU="E2E-$(date +%s%N)"
api POST /api/products "$STAFF" "{\"sku\":\"$SKU\",\"name\":\"E2E Widget\",\"description\":\"test\",\"price\":19.99,\"stock\":5,\"lowStockThreshold\":1}"
check "staff creates a product" "$STATUS" "201"
PRODUCT=$(jq -r .id <<<"$BODY")
api PATCH "/api/products/$PRODUCT" "$STAFF" '{"price":24.5}'
check "staff updates a product" "$STATUS:$(jq -r .price <<<"$BODY")" "200:24.5"
api PATCH "/api/products/$PRODUCT/stock" "$STAFF" '{"delta":5}'
check "staff adjusts stock" "$STATUS:$(jq -r .stock <<<"$BODY")" "200:10"
api GET "/api/products/$PRODUCT" "$CUSTOMER"
check "customer reads a product" "$STATUS" "200"
api DELETE "/api/products/$PRODUCT" "$STAFF"
check "staff cannot delete products (403)" "$STATUS" "403"

api POST /api/customers "$STAFF" "{\"firstName\":\"Bob\",\"lastName\":\"Walk-in\",\"email\":\"bob.$(date +%s%N)@example.com\"}"
check "staff creates a customer" "$STATUS" "201"
WALKIN=$(jq -r .id <<<"$BODY")
api DELETE "/api/customers/$WALKIN" "$STAFF"
check "staff cannot delete customers (403)" "$STATUS" "403"
api DELETE "/api/customers/$WALKIN" "$ADMIN"
check "admin deletes a customer" "$STATUS" "204"

section "Phase 2 - Order placement (customer -> inventory -> payment -> shipping -> notification)"
api GET /api/resilience "$ADMIN"
MODE=$(jq -r .communicationMode <<<"$BODY")
info "communication mode: $MODE"
MOUSE=$(product_id "$CUSTOMER" MOUSE-WL)
api GET "/api/products/$MOUSE" "$CUSTOMER"
STOCK_BEFORE=$(jq -r .stock <<<"$BODY")
api POST /api/orders "$CUSTOMER" "{\"items\":[{\"productId\":\"$MOUSE\",\"quantity\":2},{\"productId\":\"$PRODUCT\",\"quantity\":1}]}" -H 'X-Correlation-ID: e2e-order-flow'
check "customer places an order" "$STATUS" "201"
ORDER=$(jq -r .id <<<"$BODY")
check "  total computed from inventory prices (2 x 29.99 + 24.50)" "$(jq -r .totalAmount <<<"$BODY")" "84.48"
api GET "/api/products/$MOUSE" "$CUSTOMER"
check "  stock reserved in the inventory service" "$(jq -r .stock <<<"$BODY")" "$((STOCK_BEFORE - 2))"
wait_for "  order reaches SHIPPED (shipment created)" 20 order_status_is "$CUSTOMER" "$ORDER" SHIPPED
api GET "/api/payments/order/$ORDER" "$CUSTOMER"
check "  payment COMPLETED and visible to its owner" "$STATUS:$(jq -r .status <<<"$BODY")" "200:COMPLETED"
api GET "/api/shipments/order/$ORDER" "$CUSTOMER"
check "  shipment created" "$STATUS:$(jq -r .status <<<"$BODY")" "200:CREATED"
SHIPMENT=$(jq -r .id <<<"$BODY")
notifications_sent() { api GET "/api/notifications?orderId=$ORDER" "$CUSTOMER"; (( $(jq '[.data[] | select(.channel == "EMAIL")] | length' <<<"$BODY") >= 2 )); }
wait_for "  customer notified (payment + shipping emails)" 20 notifications_sent

api GET "/api/orders/$ORDER" "$OTHER"
check "another customer cannot see this order (404)" "$STATUS" "404"
api GET /api/orders "$OTHER"
check "another customer's order list does not contain it" "$(jq --arg id "$ORDER" '[.data[] | select(.id == $id)] | length' <<<"$BODY")" "0"
api GET "/api/orders?customerId=$CUSTOMER_ID" "$STAFF"
check "staff views all orders" "$STATUS:$(jq --arg id "$ORDER" '[.data[] | select(.id == $id)] | length' <<<"$BODY")" "200:1"

api PATCH "/api/shipments/$SHIPMENT/status" "$STAFF" '{"status":"IN_TRANSIT"}'
check "staff moves the shipment IN_TRANSIT" "$STATUS" "200"
api PATCH "/api/shipments/$SHIPMENT/status" "$STAFF" '{"status":"DELIVERED"}'
check "staff marks the shipment DELIVERED" "$STATUS" "200"
wait_for "  order becomes DELIVERED (shipment.delivered event)" 20 order_status_is "$CUSTOMER" "$ORDER" DELIVERED
api GET "/api/orders/$ORDER/history" "$CUSTOMER"
check "order status history is tracked" "$(jq -r '[.history[].to] | join(">")' <<<"$BODY")" "PENDING>PAID>SHIPPED>DELIVERED"

section "Phase 2 - Business failures"
WEBCAM=$(product_id "$CUSTOMER" WEBCAM-HD)
api POST /api/orders "$CUSTOMER" "{\"items\":[{\"productId\":\"$WEBCAM\",\"quantity\":50}]}" -H 'X-Correlation-ID: e2e-insufficient-stock'
check "insufficient stock -> 409 INSUFFICIENT_STOCK" "$STATUS:$(jq -r .error.code <<<"$BODY")" "409:INSUFFICIENT_STOCK"
check "  failed order is recorded (status FAILED)" "$(jq -r .order.status <<<"$BODY")" "FAILED"
FAILED_ORDER=$(jq -r .order.id <<<"$BODY")
api POST /api/orders "$CUSTOMER" '{"items":[{"productId":"00000000-0000-4000-8000-000000000000","quantity":1}]}'
check "unknown product -> 422 PRODUCT_NOT_FOUND" "$STATUS:$(jq -r .error.code <<<"$BODY")" "422:PRODUCT_NOT_FOUND"

api GET "/api/products/$MOUSE" "$CUSTOMER"
STOCK_BEFORE=$(jq -r .stock <<<"$BODY")
api POST /api/orders "$CUSTOMER" "{\"items\":[{\"productId\":\"$MOUSE\",\"quantity\":1}],\"paymentMethod\":{\"type\":\"card\",\"token\":\"tok_chargeDeclined\"}}"
check "declined card -> 402 PAYMENT_DECLINED" "$STATUS:$(jq -r .error.code <<<"$BODY")" "402:PAYMENT_DECLINED"
check "  order status PAYMENT_FAILED" "$(jq -r .order.status <<<"$BODY")" "PAYMENT_FAILED"
stock_restored() { api GET "/api/products/$MOUSE" "$CUSTOMER"; [[ "$(jq -r .stock <<<"$BODY")" == "$STOCK_BEFORE" ]]; }
wait_for "  reserved stock released (compensation)" 10 stock_restored

api POST /api/orders "$CUSTOMER" "{\"customerId\":\"$OTHER_ID\",\"items\":[{\"productId\":\"$MOUSE\",\"quantity\":1}]}"
check "customer cannot order for someone else (403)" "$STATUS" "403"

section "Phase 2 - Cancellation (refund + stock release)"
api POST /api/orders "$CUSTOMER" "{\"items\":[{\"productId\":\"$MOUSE\",\"quantity\":3}]}"
CANCEL_ORDER=$(jq -r .id <<<"$BODY")
api GET "/api/products/$MOUSE" "$CUSTOMER"
STOCK_AFTER_ORDER=$(jq -r .stock <<<"$BODY")
# cancel quickly: in hybrid mode the shipment is created asynchronously
api POST "/api/orders/$CANCEL_ORDER/cancel" "$CUSTOMER" '{"reason":"Changed my mind"}'
if [[ "$STATUS" == "200" ]]; then
  check "customer cancels own paid order" "$(jq -r .status <<<"$BODY")" "CANCELLED"
  api GET "/api/payments/order/$CANCEL_ORDER" "$CUSTOMER"
  check "  payment refunded" "$(jq -r .status <<<"$BODY")" "REFUNDED"
  api GET "/api/products/$MOUSE" "$CUSTOMER"
  check "  stock returned" "$(jq -r .stock <<<"$BODY")" "$((STOCK_AFTER_ORDER + 3))"
else
  check "order already shipped cannot be cancelled" "$STATUS:$(jq -r .error.code <<<"$BODY")" "409:ORDER_NOT_CANCELLABLE"
fi
api POST "/api/orders/$ORDER/cancel" "$CUSTOMER"
check "a delivered order cannot be cancelled (409)" "$STATUS" "409"
api DELETE "/api/orders/$FAILED_ORDER" "$STAFF"
check "staff cannot delete orders (403)" "$STATUS" "403"
api DELETE "/api/orders/$FAILED_ORDER" "$ADMIN"
check "admin deletes a finished order" "$STATUS" "204"
api DELETE "/api/products/$PRODUCT" "$ADMIN"
check "admin deletes a product" "$STATUS" "204"

section "Storefront catalog (public) and cart (Amazon DynamoDB)"
api GET "/api/catalog/products?search=MOUSE"
check "catalog is browsable without an account" "$STATUS:$(jq -r '.data[0].sku' <<<"$BODY")" "200:MOUSE-WL"
check "  catalog exposes only shopper fields" "$(jq -r '.data[0] | keys | join(",")' <<<"$BODY")" "description,id,lowStockThreshold,name,price,sku,stock"
api POST "/api/catalog/products" "" '{}'
check "  catalog is read-only (403)" "$STATUS" "403"
api PUT /api/carts/me "$CUSTOMER" "{\"items\":[{\"productId\":\"$MOUSE\",\"quantity\":2}]}"
check "customer saves a cart" "$STATUS:$(jq -r '.items[0].quantity' <<<"$BODY")" "200:2"
api GET /api/carts/me "$CUSTOMER"
check "  cart is read back from DynamoDB" "$(jq -r '.items[0].productId' <<<"$BODY")" "$MOUSE"
api GET /api/carts/me "$STAFF"
check "  staff accounts have no cart (403)" "$STATUS" "403"
api GET /api/carts/me
check "  cart requires a token (401)" "$STATUS" "401"
api DELETE /api/carts/me "$CUSTOMER"
check "  customer clears the cart" "$STATUS" "204"

section "Phase 6 - Observability"
for svc in customer-service:3001 inventory-service:3002 order-service:3003 payment-service:3004 shipping-service:3005 notification-service:3006 auth-service:3007 cart-service:3008; do
  name=${svc%%:*}
  metrics=$($COMPOSE exec -T "$name" node -e "fetch('http://127.0.0.1:${svc##*:}/metrics').then(r=>r.text()).then(t=>console.log(t))" 2>/dev/null)
  count=$(grep -cE '^(http_requests_total|http_request_duration_seconds_bucket|http_requests_in_progress|circuit_breaker_state|process_cpu_usage_percent|process_memory_usage_bytes|database_connections_active)' <<<"$metrics" || true)
  ((count >= 5)) && pass "$name exposes Prometheus metrics on /metrics" || fail "$name /metrics ($count metrics)"
done
query() { curl -s "http://localhost:9090/api/v1/query" --data-urlencode "query=$1"; }
prom_has_all_services() { [[ "$(query 'count(count by (job) (http_requests_total{job=~".+-service"}))' | jq -r '.data.result[0].value[1]')" == "8" ]]; }
wait_for "Prometheus scrapes http_requests_total from all 8 services" 40 prom_has_all_services
check "Prometheus loaded the alert rules" "$(curl -s localhost:9090/api/v1/rules | jq '[.data.groups[].rules[]] | length')" "9"
es_has_correlation() { [[ "$(curl -s "localhost:9200/ecommerce-logs-*/_search?q=correlationId:e2e-order-flow&size=0" -H 'Content-Type: application/json' -d '{"aggs":{"s":{"terms":{"field":"service"}}}}' | jq '.aggregations.s.buckets | length')" -ge 5 ]]; }
wait_for "Elasticsearch: logs of >= 5 services share correlationId e2e-order-flow" 30 es_has_correlation
es_has_error() { [[ "$(curl -s "localhost:9200/ecommerce-logs-*/_count" -H 'Content-Type: application/json' -d '{"query":{"bool":{"must":[{"term":{"correlationId":"e2e-insufficient-stock"}},{"term":{"level":"ERROR"}}]}}}' | jq .count)" -ge 1 ]]; }
wait_for "Elasticsearch: failed order has an ERROR log (Kibana root-cause search)" 30 es_has_error
check "Kibana data view provisioned" "$(curl -s localhost:5601/api/data_views/data_view/ecommerce-logs | jq -r .data_view.title)" "ecommerce-logs-*"
# 4 Phase 6 dashboards + the Phase 7 "5 - Kubernetes" dashboard
check "Grafana has the 5 dashboards" "$(curl -s -u admin:admin 'localhost:3000/api/search?tag=ecommerce' | jq length)" "5"
check "Grafana Prometheus datasource is healthy" "$(curl -s -u admin:admin localhost:3000/api/datasources/uid/prometheus/health | jq -r .status)" "OK"
# spans are exported in batches (a few seconds after the requests): poll instead of checking once
jaeger_has_services() { [[ "$(curl -s localhost:16686/api/services | jq '.data | length >= 8')" == "true" ]]; }
wait_for "Jaeger received traces from the gateway and the services" 30 jaeger_has_services

summary
