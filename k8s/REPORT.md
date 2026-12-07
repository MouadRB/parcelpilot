# Phase 7 report: deployment and orchestration with Kubernetes

> **To complete:** the results blocks below must be filled with the output of
> `./scripts/k8s-tests.sh` on your cluster (one block per test). Keep the
> terminal output, or screenshots, as evidence.

## 1. Deployed architecture

The full system runs in the `ecommerce` namespace. The diagram and the list of
manifests are in [README.md](README.md).

* **Entry point:** NGINX gateway, 2 replicas. Its configuration is in a
  ConfigMap. It is exposed by a NodePort Service (30080) or with
  `kubectl port-forward svc/api-gateway 8080:80`.
* **Microservices:** 7 Deployments, each with a ClusterIP Service: auth ×2,
  customer ×2, inventory ×2, order ×3 (HPA 2 to 8), payment ×2, shipping ×1,
  notification ×1.
* **Data:** 7 PostgreSQL StatefulSets (one database per service) and 1 RabbitMQ
  StatefulSet. Each has 1 replica, a 1 Gi PersistentVolume and a headless Service.
* **Configuration:** ConfigMap `app-config` and Secret `app-secrets` (test
  values), injected with `envFrom`.
* **Scaling and security:** the HPA `order-service-hpa` (CPU 70 %, 2 to 8
  replicas) and the NetworkPolicy `payment-allow-order-only`.
* **Optional:** in-cluster Prometheus with Kubernetes pod discovery, and Grafana
  with the Phase 6 dashboards plus the *5 - Kubernetes* dashboard.

## 2. Choices

| Topic | Choice | Reason |
|---|---|---|
| Replicas | order 3, gateway/auth/customer/inventory/payment 2, shipping/notification 1 | order is the most loaded service; auth answers the gateway for every request; asynchronous consumers tolerate a short outage |
| Resources | requests 100m / 128 Mi, limits 500m / 256 Mi per microservice | requests drive scheduling and are the HPA reference (70 % of 100m); limits cap a runaway pod |
| Liveness | `GET /health`, without dependency checks | a database outage must not restart every replica in a loop |
| Readiness | `GET /ready`: database reachable, bounded to 2 s | a pod that cannot work leaves the load balancing without being restarted |
| Startup | `startupProbe` on `/health`, up to 150 s | the service connects to its database and migrates before listening |
| Updates | `RollingUpdate` with maxSurge 1 / maxUnavailable 0, `preStop: sleep 5`, graceful shutdown | capacity never drops; in-flight requests finish |
| Gateway | `proxy_pass` to the Service names, no upstream keepalive | kube-proxy balances per connection; keepalive would pin traffic to one pod |
| Data | one PostgreSQL StatefulSet per service, 1 replica | PostgreSQL replication is out of scope |
| Observability | ELK and Jaeger not deployed; logs through `kubectl logs` (with a `pod` field) | memory: ELK alone needs several GB |
| Rate limiting | in-memory express-rate-limit disabled | its counters are per pod (N replicas = N × the limit), and it would distort the load test |

### Code changes for this phase

* **`packages/common/src/app.ts`:** split `/health` (liveness) from `/ready`
  (readiness, dependencies with a timeout). Added the `X-Pod-Name` and
  `X-App-Version` headers. On SIGTERM, in-flight requests now finish.
* **`packages/common/src/outbox.ts`:** the relay locks its batch with
  `FOR UPDATE SKIP LOCKED`, so replicas no longer publish the same events.
* **`packages/common/src/logger.ts`:** added a `pod` field to every log line.
  The Logstash UDP transport now uses the non-blocking resolver: an unreachable
  Logstash used to saturate the libuv threadpool and block the database
  reconnections.
* **`Dockerfile`:** added the `APP_VERSION` build argument, used for the
  `order-service:1.1` image.
* **Gateway (Compose) and Prometheus:** the health aggregation and the
  `ServiceDown` alert now use `/ready`.

## 3. Tests

Run with `./scripts/k8s-tests.sh` (or `./scripts/k8s-tests.sh T3` for a single
test). Each test prints its commands and checks.

### T0: deployment and full flow (end of steps 1 and 2)

`kubectl get pods -n ecommerce` shows every pod Ready. Through the gateway on
`http://localhost:8080`, the test registers a customer, logs in with a JWT and
creates an order. The order becomes `SHIPPED` through the RabbitMQ events.

```
(paste the output of ./scripts/k8s-tests.sh T0)
```

### T1: self-healing

`kubectl delete pod <order pod>` while requests are being sent. **Expected:** a
new pod is created automatically, and the service keeps answering through the
other replicas.

```
(paste the output of T1)
```

### T2: load balancing

30 requests to `/api/orders`, counted by `X-Pod-Name`:

```bash
for i in $(seq 30); do curl -s -o /dev/null -D - -H "Authorization: Bearer $TOKEN" \
  http://localhost:8080/api/orders | grep -i x-pod-name; done | sort | uniq -c
```

**Expected:** the requests are spread roughly evenly over the order pods.
kube-proxy picks a pod at random for each new connection.

```
(paste the output of T2)
```

### T3: readiness

`kubectl scale statefulset customer-db --replicas=0`, then watch
`kubectl get pods -l app=customer-service` and
`kubectl get endpointslices -l kubernetes.io/service-name=customer-service`.

**Expected:**

* the customer pods become `0/1` (not ready) and leave the EndpointSlice;
* the gateway answers 503 for `/api/customers` while the other routes keep
  working;
* the restart count stays the same.

When the database is back, the pods become Ready again without a restart.

```
(paste the output of T3)
```

### T4: autoscaling

`k6 run -e TOKEN=$TOKEN k8s/loadtest/charge.js` (ramp-up, 80 VUs, ramp-down),
while watching `kubectl get hpa,pods -n ecommerce -w` and the Grafana dashboard
*5 - Kubernetes*.

**Expected:** the HPA scales order-service above 2 replicas while the CPU is
above 70 % of the request. After the load it scales back down: 2 minutes of
stabilization, then one pod every 30 s.

```
(paste the output of T4: replicas over time, k6 summary)
```

### T5: rolling update without downtime

Build `order-service:1.1` (`APP_VERSION=1.1`) and load it into the cluster.
Under light load, run `kubectl set image deployment/order-service order-service=order-service:1.1`,
then `kubectl rollout status`, `kubectl rollout history` and
`kubectl rollout undo`.

**Expected:** no client error, or a negligible number. The `X-App-Version`
header goes from 1.0 to 1.1, then back to 1.0 after the rollback.

```
(paste the output of T5: requests by status and version)
```

### T6: NetworkPolicy (bonus)

`kubectl exec deploy/customer-service -- wget -T 3 http://payment-service:3004/health`
must be blocked, while the same call from `deploy/order-service` must succeed.
This requires a CNI that enforces NetworkPolicies, such as Calico or k3s.

```
(paste the output of T6)
```

## 4. Difficulties and notes

* **Per-connection balancing.** kube-proxy chooses a pod per TCP connection.
  The Compose gateway kept upstream connections alive (`keepalive 16`), so
  sequential requests would reuse one connection and always hit the same pod,
  and T2 would show a single pod. The Kubernetes gateway therefore opens one
  connection per request.
* **HPA versus replica count.** Once the HPA is active it owns the replica
  count: with no load it reduces order-service from 3 to 2 replicas, and
  `kubectl apply` resets the count to 3 until the HPA's next evaluation. T2 checks
  the distribution over all the Ready order pods, whatever their number.
* **Per-IP limits.** Behind `kubectl port-forward` (or a NodePort with SNAT),
  every client has the same IP address, so the gateway's per-IP rate limits act
  as global limits. They were raised for the load test.
