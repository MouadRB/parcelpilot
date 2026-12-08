# ParcelPilot — E-Commerce Order Management System

> ParcelPilot steers every order from cart to doorstep. Based on
> [chihabderghal/microservices-ecommerce-k8s](https://github.com/chihabderghal/microservices-ecommerce-k8s)
> (COSE TP3), extended for the DevOps & AWS Cloud mini-project (deployment on Amazon EKS, AWS Academy Learner Lab).

A distributed order management system built with **Express + TypeScript**
microservices, **PostgreSQL** (one database per service), **RabbitMQ**, an
**NGINX API gateway**, and a full observability stack (**ELK**,
**Prometheus/Grafana/Alertmanager**, **Jaeger**), running with **Docker Compose**
or deployed on **Kubernetes**.

It implements all seven phases of the case study:

| Phase | Topic | Where |
|---|---|---|
| 1 | Microservices foundation: Order, Inventory and Customer CRUD, one DB each, Docker | `services/*`, `Dockerfile`, `docker-compose.yml` |
| 2 | Payment, Shipping and Notification services; sync (REST) and hybrid (REST + RabbitMQ) communication | `services/order-service/src/order-service.ts`, `packages/common/src/messaging.ts` |
| 3 | NGINX API gateway: routing, CORS, rate limiting, transformation, access logs, health aggregation | `gateway/` |
| 4 | JWT authentication (refresh tokens, bcrypt, user context propagation), RBAC (admin / staff / customer) | `services/auth-service`, `packages/common/src/auth.ts`, `gateway/snippets/jwt-auth.conf` |
| 5 | Circuit breaker, retry with exponential backoff and jitter, timeouts, fallbacks, bulkhead, rate limiting | `packages/common/src/http-client.ts`, `retry.ts`, `rate-limit.ts` |
| 6 | Structured JSON logs + correlation IDs, Prometheus metrics, ELK, Grafana dashboards, alerting, Jaeger tracing | `packages/common/src/logger.ts`, `metrics.ts`, `tracing.ts`, `observability/` |
| 7 | Kubernetes: Deployments, Services, StatefulSets, ConfigMap/Secret, probes, resources, HPA, rolling updates, NetworkPolicy | `k8s/`, `scripts/k8s-*.sh` (see [k8s/README.md](k8s/README.md)) |

It also meets the seven criteria of the **DevOps & AWS Cloud mini-project** (AWS Academy Learner Lab); the
step-by-step deployment is in [section 10](#10-aws-deployment-learner-lab):

| Criterion | Where | Report |
|---|---|---|
| 1. Infrastructure as Code: VPC without NAT, EKS + 2 × t3.medium with LabRole, S3/DynamoDB remote state, clean apply/destroy | `terraform/`, `scripts/bootstrap-state.sh`, `scripts/infra.sh` | Parts 1, 5 |
| 2. Jenkins CI/CD: GitHub webhook, Docker build, Trivy, ECR push, EKS deploy, rollout check | `Jenkinsfile`, `scripts/ci/`, `terraform/jenkins*.tf*`, `scripts/jenkins.sh` | Part 7 |
| 3. Kubernetes: the microservices, probes, rolling update and rollback, HPA | `k8s/`, `scripts/rollout-test.sh`, `scripts/hpa-test.sh` | Parts 2, 3, 6, 10 |
| 4. Observability: Prometheus + Grafana on gp3, exported JSON dashboard, tested alert, CloudWatch comparison | `monitoring/`, `scripts/monitoring.sh`, [docs/cloudwatch-vs-prometheus.md](docs/cloudwatch-vs-prometheus.md) | Part 8 |
| 5. Managed and serverless: DynamoDB carts, CloudWatch alarm → SNS → Python Lambda → DynamoDB incidents + S3 | `services/cart-service`, `terraform/serverless.tf`, `lambda/`, `scripts/incidents.sh` | Parts 4, 9 |
| 6. Security and FinOps: LabRole only, no AWS key in Git, restricted ports, CLI-verified cleanup | `scripts/check-secrets.sh`, `scripts/security-check.sh`, `scripts/cleanup.sh` | Parts 1, 10 |
| 7. Documentation: this README, post-mortem, Learner Lab restrictions | [docs/postmortem/](docs/postmortem/), [docs/learner-lab-restrictions.md](docs/learner-lab-restrictions.md) | Part 11 |

The reports of each part are in [docs/report/](docs/report/) (PDF, sources in `docs/report/src/`).

---

## 1. Quick start

Requirements: Docker with Compose v2, about 6 GB of free RAM (most of it for the ELK stack), plus `curl` and `jq` to run the test scripts.

```bash
docker compose up -d --build
```

Wait about a minute for every container to report `healthy` (`docker compose ps`). Then:

```bash
curl -s http://localhost:8080/health | jq
```

| Component | URL | Credentials |
|---|---|---|
| **API Gateway** (single entry point) | http://localhost:8080 | JWT |
| **Storefront** (`ui/`, see below) | http://localhost:3100 | shopper accounts |
| Grafana (5 dashboards) | http://localhost:3000 | admin / admin |
| Prometheus | http://localhost:9090 | — |
| Alertmanager | http://localhost:9093 | — |
| Kibana | http://localhost:5601 | — |
| Jaeger | http://localhost:16686 | — |
| RabbitMQ management | http://localhost:15672 | ecommerce / ecommerce |

Seeded accounts: `admin@ecommerce.local` / `Admin@12345` and
`staff@ecommerce.local` / `Staff@12345`. Customers sign up with `POST /auth/register`.
Eight demo products are seeded in the inventory.

Each service's port (3001–3007) is also published on `127.0.0.1` for
debugging. Clients are meant to go through the gateway.

### Storefront (`ui/`)

A Next.js storefront (design system in [`DESIGN.md`](DESIGN.md)) sits in front of the gateway.
Browsers only talk to the storefront: its `/api/*` routes call the gateway server-side and keep
the JWT pair in httpOnly cookies (backend-for-frontend).

```bash
cd ui && cp .env.example .env.local      # GATEWAY_URL=http://localhost:8080 (or 8081)
npm ci && npm run build && npx next start -p 3100
```

### Automated tests

```bash
./scripts/e2e.sh          # phases 1, 2, 3, 4 and 6 through the gateway (~1 min)
./scripts/resilience.sh   # phase 5 test procedures; stops and starts containers (~8 min)
```

Unit tests cover retry/backoff, the resilient HTTP client (retry, timeout,
circuit breaker against a real HTTP server), JWT, and RBAC. Integration tests
run against a throwaway PostgreSQL started with Testcontainers (Docker must be
running): the transactional outbox relay, and the order orchestration (both
communication modes, every failure branch, deferred payments, cancellation,
reconciler) with fake downstream services:

```bash
npm ci && npm test
```

---

## 2. Architecture

```
                         ┌────────────────────────────────────────────┐
  client ──HTTP──▶  NGINX API Gateway :8080  (JWT via auth_request, CORS,
                         │ rate limit, correlation id, /health aggregation)
      ┌──────────┬───────┴─────┬─────────────┬──────────────┬──────────────┬──────────────┐
      ▼          ▼             ▼             ▼              ▼              ▼              ▼
   auth-svc  customer-svc  inventory-svc  order-svc     payment-svc   shipping-svc  notification-svc
    :3007      :3001         :3002         :3003          :3004         :3005          :3006
      │          │             │             │              │              │              │
   auth-db   customer-db  inventory-db   order-db      payment-db    shipping-db  notification-db
                                             │   ╲ REST (circuit breaker, retry, timeout)
                                             │    ╲───────────────▶ customer / inventory / payment
                                             ▼
                               RabbitMQ  (topic exchange `ecommerce.events` + work queues)
```

### Services and bounded contexts

| Service | Responsibility | Database tables |
|---|---|---|
| auth-service | Login, registration, JWT + refresh tokens, `/auth/verify` for the gateway, staff/admin accounts | users, refresh_tokens |
| customer-service | Customer profiles | customers |
| inventory-service | Products, stock, idempotent reservations per order | products, reservations |
| order-service | Order lifecycle, orchestration, status history, reconciliation | orders, order_items, order_status_history, outbox |
| payment-service | Payment processing (simulated gateway with chaos controls), refunds | payments, outbox |
| shipping-service | Shipments, tracking, delivery status | shipments, cancelled_orders, outbox |
| notification-service | Email/SMS notifications (simulated), Alertmanager webhook | notifications |
| cart-service | Shopping carts of signed-in customers | Amazon DynamoDB table `parcelpilot-carts` (DynamoDB Local in Compose) |

All services share one internal library, `packages/common`, so the
cross-cutting concerns are implemented once: logging, metrics, tracing,
the resilient HTTP client, messaging, the outbox, auth/RBAC, rate limiting,
and error handling. Each service builds into its own image from the shared
multi-stage `Dockerfile` (`--build-arg SERVICE=<name>`).

### Project layout

```
packages/common/          shared library (+ unit tests in test/)
services/<name>/src/      one Express app per service (index.ts = bootstrap)
gateway/                  nginx.conf, JWT snippet, njs health aggregator
observability/            prometheus, alertmanager, blackbox, logstash, kibana, grafana
k8s/                      Kubernetes manifests (Phase 7), cluster config, k6 load test
scripts/                  e2e.sh, resilience.sh, k8s-deploy.sh, k8s-tests.sh
```

---

## 3. Phase 2: inter-service communication

### Communication matrix

| From → To | Type | Purpose | Timeout |
|---|---|---|---|
| Order → Customer | REST | validate customer, get default address | 3 s |
| Order → Inventory | REST | reserve stock and get prices / commit / release | 3 s |
| Order → Payment | REST, **circuit breaker** | charge / refund | 5 s |
| Order → Shipping | REST (sync mode) | create shipment | 5 s |
| Order → Notification | REST (sync mode) | notify the customer | 10 s |
| Auth → Customer | REST | create the profile on registration | 3 s |
| Shipping → Order | REST | fetch order details when triggered by an event | 3 s |
| Notification → Customer | REST | resolve email and phone | 3 s |
| Payment ⇒ `payment.completed` / `payment.failed` / `payment.refunded` | event | Order (resumes deferred payments), Shipping (starts delivery), Notification | — |
| Order ⇒ `order.created` / `order.payment_pending` / `order.failed` / `order.cancelled` | event | Notification; Shipping (cancels the shipment) | — |
| Shipping ⇒ `shipment.created` / `shipment.delivered` / `shipment.cancelled` | event | Order (status), Notification | — |
| Order → `payment.requests` / `shipping.requests` / `notification.requests` | work queue | fallbacks: process later | — |

### Two solutions, one switch: `COMMUNICATION_MODE`

* **`sync` (solution A, synchronous only).** The Order Service orchestrates
  everything over REST: customer → inventory → payment → shipping → notification.
* **`hybrid` (solution B, the default).** Steps that need an immediate answer
  stay synchronous (customer, inventory, payment). The rest is event-driven:
  the Payment Service emits `payment.completed`, the Shipping Service listens
  to it to start delivery, and the Notification Service listens to every event
  to email the customer.

```bash
COMMUNICATION_MODE=sync docker compose up -d     # switch to solution A
docker compose up -d                             # back to hybrid
```

Consumers bind or unbind their queues according to the mode, so switching
modes never produces duplicates.

### Reliability building blocks

* **Transactional outbox.** An event is stored in the same database
  transaction as the state change, then relayed to RabbitMQ with publisher
  confirms. No event is lost if RabbitMQ is down. A message that fails to
  publish is retried with exponential backoff (it never blocks the messages
  behind it) and is parked after `OUTBOX_MAX_ATTEMPTS` (15) failures
  (`OutboxMessagesParked` alert).
* **Idempotency everywhere.** Reservations, payments and shipments are
  unique per `orderId`, and notifications are de-duplicated. Retries and
  at-least-once delivery are therefore safe.
* **Delayed retry and DLQ.** A failed message goes to `<queue>.retry`
  (TTL, then dead-lettered back to the queue). After the maximum number of
  attempts it is parked in `<queue>.dlq`.
* **Guarded state machine.** Order status changes are conditional updates
  under a row lock, with a status history. Concurrent REST flows and events
  can never move an order backwards.
* **Compensations and reconciler.** Failed or cancelled orders release
  their stock, cancelled paid orders are refunded, and a not-yet-dispatched
  shipment is cancelled. A periodic reconciler retries any compensation that
  could not run immediately, and re-requests the shipment of a PAID order that
  still has none after `SHIPMENT_RECOVERY_AFTER_SECONDS` (300 s), e.g. because
  the shipment request was dead-lettered while the Order Service was down.

Order statuses: `PENDING → PAID → SHIPPED → DELIVERED`, with
`PENDING_PAYMENT` for a deferred payment, and the terminal states `FAILED`,
`PAYMENT_FAILED` and `CANCELLED`.

---

## 4. Phase 3: API gateway (NGINX)

| Route | Upstream | Auth |
|---|---|---|
| `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `GET /auth/me` | auth-service | public (`/auth/me` needs a JWT) |
| `/api/users` | auth-service `/users` | JWT (admin) |
| `/api/customers` | customer-service | JWT |
| `/api/products` | inventory-service | JWT |
| `/api/orders`, `/api/resilience` | order-service | JWT |
| `/api/payments` | payment-service | JWT |
| `/api/shipments` | shipping-service | JWT |
| `/api/notifications` | notification-service | JWT |
| `/api/carts` | cart-service | JWT (customers) |
| `GET /api/catalog/products[/:id]` | inventory-service `/catalog` (read-only, shopper fields) | public |
| `GET /health` | all services (aggregated with njs) | public |

Gateway features:

* **Request routing.** Upstreams are re-resolved through Docker DNS, so the
  gateway starts even if a service is down and follows restarted containers.
* **CORS.** Preflight requests are answered by the gateway. Only
  `localhost` origins are allowed.
* **Rate limiting.** 20 req/s per IP (burst 40) on `/api`, 5 req/s on
  `/auth`, 50 concurrent connections per IP. Rejections are JSON 429s.
* **Request transformation.** The gateway adds `X-Correlation-ID`,
  `X-User-*` (user context), `X-Forwarded-*` and `X-Request-Start`, and
  strips any client-supplied `X-User-*` or `X-Internal-Token` headers.
* **Response transformation.** It hides `X-Powered-By`, adds security
  headers and `X-Correlation-ID`, and turns its own errors into JSON.
* **Access logging.** JSON access logs carry the correlation id, trace id,
  user id and upstream timings.
* **Health check aggregation.** `GET /health` returns the status of the 7
  services and their dependencies (database, RabbitMQ), from each service's
  readiness endpoint `/ready`.
* **Tracing.** The gateway starts the W3C trace (OpenTelemetry module), so
  Jaeger shows the full request path.
* **Internal endpoints.** `/internal/*` service-to-service endpoints are
  never routed by the gateway.

---

## 5. Phase 4: authentication and authorization

* **`POST /auth/login`** returns an access token (HS256 JWT, 15 min) and a
  refresh token (random, stored as a SHA-256 hash, 7 days).
* **`POST /auth/refresh`** rotates the refresh token. Reusing a
  rotated token revokes all of that user's sessions (theft detection).
* **Password hashing.** Passwords are hashed with bcrypt, and login takes
  constant time whether or not the email exists. Failed logins are limited
  per IP and email.
* **Token validation at the gateway.** NGINX `auth_request` calls
  `GET /auth/verify` for every `/api` request. A valid token yields the user
  context in `X-User-Id`, `X-User-Role`, `X-User-Email` and `X-Customer-Id`.
* **User context propagation.** The gateway forwards these headers. Services
  also re-verify the JWT (zero trust) and propagate the context to downstream
  calls and logs.
* **Service-to-service calls.** `/internal/*` endpoints require a shared
  `X-Internal-Token`.

### RBAC

| Permission | admin | staff | customer |
|---|:-:|:-:|:-:|
| Create orders | ✔ | | ✔ (for themselves) |
| View orders | all | all | own |
| Update order status (SHIPPED/DELIVERED) | ✔ | ✔ | |
| Cancel orders | any | any | own |
| Delete (finished) orders | ✔ | | |
| View customers | all | all | own |
| Create customers / update any customer | ✔ | ✔ | update own |
| Delete customers | ✔ | | |
| View products | ✔ | ✔ | ✔ |
| Create/update products, adjust stock | ✔ | ✔ | |
| Delete products | ✔ | | |
| View payments / shipments / notifications | all | all | own |
| Update shipment status | ✔ | ✔ | |
| Manage users, resilience/chaos controls | ✔ | | |

The permission map lives in `packages/common/src/auth.ts`. A customer who
requests another customer's order gets 404 (the order's existence is not
revealed).

---

## 6. Phase 5: resilience

Every inter-service call goes through `ServiceClient`
(`packages/common/src/http-client.ts`):

```
caller → retry (backoff + jitter) → circuit breaker (+ bulkhead) → axios (explicit timeout)
```

| Pattern | Configuration |
|---|---|
| **Circuit breaker** (opossum) | Opens when **more than 50%** of calls fail (opossum's threshold is strictly greater) and **at least 10 calls** are in the statistics window. Stays **OPEN for 30 s**, then goes HALF-OPEN and lets **exactly one test request** through. 4xx answers are not counted as failures. State changes are logged (WARN/INFO) and exported as metrics. Statistics window: 120 s, reset when the circuit closes. |
| **Retry** | **3 retries** with exponential backoff **1 s, 2 s, 4 s**, **±30% jitter**. Only network errors, timeouts and 5xx are retried, never 4xx. Retrying stops as soon as the circuit opens. |
| **Timeout** | Customer 3 s, Inventory 3 s, Payment 5 s, Shipping 5 s, Notification 10 s. Every HTTP call has a hard deadline (`AbortSignal.timeout`). |
| **Fallback A: Payment down** | The payment is queued (`payment.requests`) and the order returns **202 `PENDING_PAYMENT`**. When the Payment Service is back it processes the queue, and the order becomes PAID and ships. |
| **Fallback B: Notification down** | The notification is queued (`notification.requests` in sync mode; the durable event queue in hybrid mode). Order creation never fails because of it. |
| **Fallback C: Customer down** | Cached customer data is used (node-cache, 1 h). If nothing is cached the request fails fast with 503. |
| **Bulkhead** | At most 25 concurrent calls per downstream service (opossum `capacity`). DNS resolution is isolated per call (non-blocking resolver). |
| **Rate limiting** (express-rate-limit) | General API: 100 requests per 15 min per IP. Order creation: 10 per min per user. Payment processing: 5 per min per customer. Rejections return HTTP 429. |

Two circuit breaker choices are deliberate:

* **120 s statistics window.** When the Payment Service is down, each call
  waits the full 5 s timeout and is retried, so a client sends about one call
  every 6.7 s. opossum's default 10 s window could therefore never hold the
  required 10 calls. With 120 s, the spec's Test 1 works as described: 10
  successes followed by failures open the circuit once failures exceed 50%.
  The window is configurable with `CB_ROLLING_WINDOW_MS`.
* **Statistics reset on close.** opossum keeps old failures in its window,
  so a recovered service would trip the circuit again on its first error.
  As in Resilience4j, the client starts fresh statistics when the circuit
  closes (covered by a unit test).

**DNS bulkhead.** When a container is stopped, resolving its name through
Docker DNS hangs for about 5 s. Node's default `dns.lookup` uses the
4-thread libuv pool, so a few concurrent calls to a dead Payment Service
filled it, and calls to the *healthy* Customer and Inventory services
then timed out as well: a cascading failure inside the process. Service
names are now resolved with the non-blocking c-ares resolver, with a
500 ms timeout and a 5 s cache (`packages/common/src/dns.ts`). A dead
dependency only affects the calls made to it. Measured with the Payment
Service down and 10 concurrent orders:

* before the fix: 13 s per order, with the healthy services timing out;
* after: about 1.5 s, and about 150 ms once the circuit is OPEN.

**Chaos controls for the tests.** `PUT /api/payments/chaos` (admin) with
`{"failureRate":0.5,"delayMs":0}` makes half of the payment calls fail, and
`{"failureRate":0,"delayMs":10000}` makes the gateway answer after 10 s.
Live circuit breaker states are available at `GET /api/resilience` (admin).

The spec's test procedures are automated in `scripts/resilience.sh`:

1. **Circuit breaker:** 10 successful orders, stop payment-service, the circuit opens and calls then fail fast in under 1 s. After 30 s it goes HALF-OPEN; restart payment-service and the next request closes it. Queued payments are processed afterwards.
2. **Retry:** 50% payment failure rate, 20 orders; failed calls are retried and succeed after 2–3 attempts.
3. **Timeout:** payment answers after 10 s; each attempt times out at 5 s, so there is no indefinite wait.
4. **Fallback:** stop notification-service; orders still succeed, notifications are queued and delivered later. Customer-service down: cached data is used.
5. **Rate limiting:** the 6th payment and the 11th order within a minute get HTTP 429.

The burst tests exceed the Phase 5 rate limits on purpose, so the script
recreates the services with `RATE_LIMIT_ENABLED=false` and re-enables
rate limiting for the last test.

---

## 7. Phase 6: observability

### Structured logging (winston, JSON)

Every log line contains `timestamp` (ISO 8601), `service`, `level`
(ERROR/WARN/INFO/DEBUG), `eventType`, `correlationId`, `trace_id`/`span_id`,
and the relevant context (`orderId`, `customerId`, `userId`, ...). The
logged events cover:

* request received and response sent;
* calls to other services (before and after);
* database queries (DEBUG, with duration);
* business events;
* errors, with stack traces.

Logs go to stdout (`docker compose logs`) and to Logstash over UDP.

### Correlation IDs

The gateway reuses a safe incoming `X-Correlation-ID` or generates a UUID,
returns it in the response, and forwards it. Services keep it in
AsyncLocalStorage, add it to every log line, and pass it on: as a header on
REST calls, and as a message property on RabbitMQ messages, so consumers log
it too.

```bash
curl -H 'X-Correlation-ID: test-123' ...   # then search correlationId: "test-123" in Kibana
```

### ELK

Services send logs to Logstash, which writes them to Elasticsearch
(`ecommerce-logs-YYYY.MM.dd`, explicit mapping). Kibana is provisioned
automatically with the `ecommerce-logs-*` data view and these saved
searches: *Errors*, *Warnings and errors*, *Order lifecycle events*,
*Resilience events*, *RabbitMQ messaging*, *Prometheus alerts received*.

Useful KQL queries (Discover):

| Need | KQL |
|---|---|
| By correlation id | `correlationId : "test-123"` |
| By service | `service : "order-service"` |
| By level | `level : "ERROR"` or `level : ("WARN" or "ERROR")` |
| By order / customer | `orderId : "<uuid>"`, `customerId : "<uuid>"` |
| Root cause of a failed order | `orderId : "<uuid>" and level : "ERROR"` |
| Circuit breaker activity | `eventType : circuit_breaker.*` |

Use the time picker to filter by time range.

### Metrics (prom-client, `GET /metrics` on every service)

* **Application:** `http_requests_total{service,method,endpoint,status}`,
  `http_request_duration_seconds`, `http_requests_in_progress`,
  `http_request_errors_total`.
* **Business:** `orders_created_total`, `orders_failed_total{reason}`,
  `order_items_sold_total{product}`, `payment_amount_total`,
  `payments_processed_total{status}`, `inventory_stock_level{sku}`,
  `inventory_low_stock_products`, `shipments_created_total`,
  `notifications_sent_total`, `auth_logins_total`, ...
* **Resilience:** `circuit_breaker_state{source,service}` (0=CLOSED, 1=OPEN,
  2=HALF_OPEN), `circuit_breaker_opened_total`,
  `circuit_breaker_rejected_total`, `retry_attempts_total`,
  `timeout_errors_total`, `fallback_executions_total`,
  `rate_limit_rejected_total`.
* **Infrastructure:** `process_cpu_usage_percent`,
  `process_memory_usage_bytes`, `database_connections_active`,
  `rabbitmq_messages_pending{queue}`, plus Node.js default metrics and
  RabbitMQ's own exporter.

Prometheus scrapes every 15 s and also probes each `/ready` endpoint with
the blackbox exporter.

### Grafana dashboards (folder *E-commerce*)

1. **System Overview:** requests per second, error rate, average and p95 response time, health of every service, CPU and memory.
2. **Per-Service Metrics:**
   * Order: orders created and failed, response time.
   * Payment: payments by status, circuit breaker.
   * Inventory: stock operations, low-stock alerts, stock levels.
   * Customer: lookups, response time.
   * Shipping and Notification.
3. **Resilience Monitoring:** circuit breaker state timeline, open events, rejected requests, retries, timeouts, fallbacks, 429s, queued messages.
4. **Business Metrics:** orders per hour, revenue, average order value, top products sold, orders by status, customer activity.

The dashboards are generated by `observability/grafana/generate-dashboards.mjs`.
A fifth dashboard, **5 - Kubernetes**, shows pods, per-pod traffic and the
autoscaling. It is filled by the in-cluster Prometheus of Phase 7.

### Alerting (Prometheus → Alertmanager → notification-service webhook)

| Alert | Condition | Severity |
|---|---|---|
| HighErrorRate | 5xx rate > 5% for 5 min | critical |
| SlowResponseTime | p95 > 1 s for 5 min | warning |
| CircuitBreakerOpen | `circuit_breaker_state == 1` | critical |
| ServiceDown | `/ready` probe failing for 1 min | critical |
| MetricsEndpointDown | scrape failing for 1 min | critical |
| HighMemoryUsage | > 80% of the container memory limit for 10 min | warning |
| LowStock, DeadLetteredMessages, OutboxMessagesParked | extra business and operational alerts | warning |

Alertmanager posts each alert to the notification-service, which "pages
on-call": the alert is logged with `eventType: alert.received` and stored as
an ONCALL notification.

### Distributed tracing (Jaeger)

OpenTelemetry auto-instrumentation covers HTTP, Express, PostgreSQL,
RabbitMQ and winston. It is preloaded with `node -r @ecom/common/tracing`.
Traces start at the gateway and follow REST calls and RabbitMQ messages. In
Jaeger, look for the `api-gateway` or `order-service` service.

---

## 8. Phase 7: Kubernetes

The `k8s/` directory deploys the whole platform in the `retail` namespace, with Kustomize:
an environment-independent `base/` and one overlay per cluster (`kind` locally, `eks` on AWS).

* **Services:** 8 microservice Deployments, each with a ClusterIP Service.
* **Data:** one PostgreSQL StatefulSet holding the 7 service databases, and RabbitMQ, each with a
  persistent volume. Carts live in DynamoDB (DynamoDB Local on kind).
* **Edge:** the NGINX API gateway (internal ClusterIP) and the storefront, the public entry point
  (NodePort on kind, AWS load balancer on EKS), with an HPA (2 to 5 replicas).
* **Configuration:** a ConfigMap and a Secret generated per environment (never committed).
* **Security:** non-root pods with a read-only root filesystem, and a NetworkPolicy that isolates Payment.

```bash
./scripts/k8s-deploy.sh kind     # staged pipeline: config → data → backend → edge
./scripts/k8s-smoke.sh           # end-to-end check through the storefront (http://localhost:30080)
```

Service changes made for Kubernetes:

* **Liveness and readiness.** Every service exposes `GET /health` (liveness:
  the process answers, no dependency check) and `GET /ready` (readiness: its
  database answers, each check bounded to 2 s).
* **Pod identity.** Responses carry `X-Pod-Name` (Downward API) and
  `X-App-Version` (the image's `APP_VERSION` build argument), so load balancing
  and rolling updates are visible.
* **Graceful shutdown.** In-flight requests finish before the process exits.
* **Outbox with several replicas.** The relay locks its batches
  (`FOR UPDATE SKIP LOCKED`), so replicas do not publish the same events.

Layout and deployment pipeline: [k8s/README.md](k8s/README.md).

---

## 9. API examples

```bash
G=http://localhost:8080
# register (creates the customer profile in the Customer Service)
curl -s -X POST $G/auth/register -H 'Content-Type: application/json' -d '{
  "email":"alice@example.com","password":"Passw0rd!","firstName":"Alice","lastName":"Martin",
  "phone":"+33600000000",
  "address":{"street":"1 rue de Paris","city":"Paris","postalCode":"75001","country":"France"}}'
TOKEN=$(curl -s -X POST $G/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"alice@example.com","password":"Passw0rd!"}' | jq -r .accessToken)

curl -s $G/api/products -H "Authorization: Bearer $TOKEN" | jq '.data[] | {id, sku, price, stock}'

# place an order (paymentMethod is optional; tok_visa succeeds, tok_chargeDeclined is declined)
curl -s -X POST $G/api/orders -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'X-Correlation-ID: demo-001' \
  -d '{"items":[{"productId":"<product-id>","quantity":2}],"paymentMethod":{"type":"card","token":"tok_visa"}}'

curl -s $G/api/orders/<order-id>/history -H "Authorization: Bearer $TOKEN"
curl -s -X POST $G/api/orders/<order-id>/cancel -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"reason":"changed my mind"}'
```

Order creation responses:

| Status | Meaning |
|---|---|
| `201` | paid (sync mode: shipped) |
| `202` | `PENDING_PAYMENT`: the payment fallback was used |
| `402` | payment declined |
| `409` | insufficient stock |
| `422` | unknown product or customer |
| `429` | rate limited |
| `503` | a critical dependency is unavailable |

Every error has the form
`{ "error": { "code", "message", "details" }, "correlationId" }`.

## 10. AWS deployment (Learner Lab)

Everything below runs from a clean clone, in an AWS Academy Learner Lab session (us-east-1). Nothing is
created by hand in the console, and no AWS key is ever written to the repository.

### Architecture on AWS

```
GitHub ──push──► Jenkins (EC2 t3.medium, Elastic IP, LabInstanceProfile)
                   │ test · docker build · Trivy · push ──► ECR (9 repositories)
                   │ kubectl set image (ServiceAccount jenkins-deployer)
                   ▼
Internet ──► AWS load balancer ──► EKS eks-parcelpilot (1.35, 2 × t3.medium, public subnets, no NAT)
                                    namespace retail: storefront (HPA 2-5) → api-gateway → 8 services,
                                                      PostgreSQL + RabbitMQ on gp3 volumes
                                    namespace monitoring: Prometheus, Grafana (gp3), alert rules
                                    cart-service ──► DynamoDB parcelpilot-carts (via the node's LabRole)
Node CPU ──► CloudWatch alarm ──► SNS ──► Lambda (Python) ──► DynamoDB parcelpilot-incidents + S3 archive
Terraform state: S3 parcelpilot-tfstate-<account> + DynamoDB lock table (created once, kept)
```

### Prerequisites

- Docker, `git`, `jq`, `curl`, and [mise](https://mise.jdx.dev) for the pinned tools: `mise install`
  installs AWS CLI, Terraform, kubectl, Helm, k6 and kind at the versions in `mise.toml`.
- A Learner Lab session: *Start Lab*, then *AWS Details → AWS CLI*; copy the credentials into
  `~/.aws/credentials` (mode 600) and set the region: `aws configure set region us-east-1`. They expire with
  the session (4 h) and must be copied again next time.
- Optional: `export BUDGET_EMAIL=<address>` before the first run to receive the budget alerts.

### One session

```bash
export TF_VAR_jenkins_enabled=true     # include the Jenkins server (omit for the cluster only)
./scripts/up.sh                        # about 30 min: state bucket + budget, Terraform, images, app, monitoring
```

`up.sh` chains four scripts that can each be rerun alone:

| Step | Command | What it does |
|---|---|---|
| 1 | `./scripts/infra.sh up` | Preflight, remote state and budget (`bootstrap-state.sh`), `terraform fmt/validate/test`, saved plan, apply (~56 resources), kubeconfig, verification |
| 2 | `./scripts/k8s-deploy.sh eks` | Builds the images, pushes them to ECR, generates the secrets, deploys `k8s/overlays/eks` in stages |
| 3 | `./scripts/monitoring.sh install` | kube-prometheus-stack, ServiceMonitors, alert rules, dashboards |
| 4 | `./scripts/jenkins.sh setup` | Deploy ServiceAccount for Jenkins, its kubeconfig in SSM |

It prints the storefront URL. Then, as needed:

```bash
STOREFRONT=http://<load balancer> ./scripts/k8s-smoke.sh # end-to-end order through the storefront
./scripts/monitoring.sh grafana                          # Grafana on http://localhost:3000
./scripts/jenkins.sh status && ./scripts/jenkins.sh password   # Jenkins URL and admin password
./scripts/jenkins.sh webhook                             # GitHub push webhook (delete it after the session)
./scripts/incidents.sh force | stress | history          # Part 9 incident chain
./scripts/hpa-test.sh && ./scripts/rollout-test.sh       # Part 10 autoscaling and zero-downtime tests
./scripts/security-check.sh                              # PASS / WARN / FAIL checklist
```

### End of every session (mandatory)

```bash
./scripts/cleanup.sh      # namespaces (load balancer, volumes) → terraform destroy → leftover check
```

It must end with **ALL CLEAR**: every billable resource type is checked with the CLI, and a check that cannot
run counts as a failure. The state bucket, its lock table, the incident archive and the budget are kept.

Approximate cost while running: EKS control plane 0.10 USD/h, three t3.medium (2 nodes + Jenkins) about
0.125 USD/h, plus the load balancer, public IPv4 addresses and EBS volumes: about **0.30 USD per hour**. A
destroyed environment costs almost nothing (a few KB in S3, an idle on-demand table).

More detail: [terraform/README.md](terraform/README.md) (Terraform, Jenkins, incidents),
[k8s/README.md](k8s/README.md), [monitoring/README.md](monitoring/README.md), [lambda/README.md](lambda/README.md),
and the lab's restrictions and their workarounds in [docs/learner-lab-restrictions.md](docs/learner-lab-restrictions.md).
Offline checks without an AWS account: `cd terraform && terraform init -backend=false && terraform test`.
