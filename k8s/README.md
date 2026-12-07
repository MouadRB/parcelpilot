# Phase 7: Kubernetes deployment

All the manifests of the system. The `ecommerce` namespace contains 7
microservices, 7 PostgreSQL databases, RabbitMQ and the NGINX gateway.

```
                         Browser / Postman / k6
                                  │
          kubectl port-forward svc/api-gateway 8080:80   or NodePort 30080
                                  │
 ┌──────────────────────────── namespace: ecommerce ─────────────────────────────┐
 │           api-gateway (NGINX, 2 replicas) ── Service NodePort :80             │
 │     /auth, /api/users  /api/customers  /api/products  /api/orders  /api/...   │
 │        │              │               │                │                     │
 │   auth (×2)     customer (×2)   inventory (×2)    order (×3, HPA 2-8)         │
 │                                                    │   │   │                  │
 │                         REST ┌─────────────────────┘   │   └──── payment (×2) │
 │                              ▼                         ▼     (NetworkPolicy)  │
 │                  customer / inventory       RabbitMQ (StatefulSet ×1)         │
 │                                              │          │                     │
 │                                       shipping (×1)  notification (×1)        │
 │                                                                               │
 │  one database per service: PostgreSQL StatefulSet ×1 + 1 Gi volume            │
 │  (auth-db, customer-db, inventory-db, order-db, payment-db, shipping-db,      │
 │   notification-db)                                                            │
 └───────────────────────────────────────────────────────────────────────────────┘
```

## Files and deployment order

`kubectl apply -f k8s/` applies the files in alphabetical order, which is the
deployment order (only the top-level directory: sub-directories are not applied):

| File | Objects | Why this order |
|---|---|---|
| `00-namespace.yaml` | Namespace `ecommerce` | everything else lives in it |
| `01-app-config.yaml` | ConfigMap `app-config` | non-sensitive configuration, read at container start |
| `02-app-secrets.yaml` | Secret `app-secrets` (test values) | JWT key, passwords |
| `10-rabbitmq.yaml` | StatefulSet + headless Service | broker before its producers and consumers |
| `11-…17-*-db.yaml` | 7 × PostgreSQL StatefulSet + headless Service | databases before the services |
| `20-…26-*-service.yaml` | 7 × Deployment + ClusterIP Service | microservices |
| `30-api-gateway.yaml` | ConfigMap (nginx.conf) + Deployment + NodePort Service | NGINX resolves the Service names at startup |
| `40-order-service-hpa.yaml` | HorizontalPodAutoscaler | needs metrics-server |
| `50-payment-networkpolicy.yaml` | NetworkPolicy (bonus) | needs a CNI that enforces it |

Sub-directories (applied separately):

| Directory | Content |
|---|---|
| `cluster/` | `kind-config.yaml`: local cluster with the NodePorts mapped to the host |
| `observability/` | optional Prometheus (pod discovery) + blackbox exporter + Grafana: `kubectl apply -f k8s/observability/` |
| `loadtest/` | `charge.js`: k6 load test (T4) |

Startup order does not need to be enforced: a service whose database is not
ready yet retries the connection (startup probe up to 150 s), and RabbitMQ
consumers reconnect on their own.

## Quick start

Requirements: Docker, kubectl, jq, and kind, k3d or minikube. Allow about 8 GB
of RAM.

```bash
cd code
./scripts/k8s-deploy.sh kind          # or k3d / minikube; OBSERVABILITY=false to skip Prometheus/Grafana
kubectl port-forward svc/api-gateway 8080:80 -n ecommerce
curl -s http://localhost:8080/health | jq     # 7 services UP
./scripts/k8s-tests.sh                # T0 to T6 (about 12 minutes), or e.g. ./scripts/k8s-tests.sh T2 T3
```

`k8s-deploy.sh` does the following:

1. Creates the cluster.
2. Builds the 7 images with an explicit tag, `docker build --build-arg SERVICE=order-service --build-arg APP_VERSION=1.0 -t order-service:1.0 .`, and loads them (`kind load docker-image`, `k3d image import` or `minikube image load`).
3. Installs metrics-server (on kind: the official manifest plus `--kubelet-insecure-tls`).
4. Runs `kubectl apply -f k8s/`.
5. Waits for every rollout.

The manual equivalent:

```bash
kind create cluster --config k8s/cluster/kind-config.yaml
for s in auth customer inventory order payment shipping notification; do
  docker build --build-arg SERVICE=$s-service --build-arg APP_VERSION=1.0 -t $s-service:1.0 .
  kind load docker-image $s-service:1.0 --name ecommerce
done
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.7.2/components.yaml
kubectl patch deployment metrics-server -n kube-system --type=json \
  -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
kubectl apply -f k8s/
kubectl get pods -n ecommerce -w
```

Remove everything: `kubectl delete -f k8s/` (the PersistentVolumeClaims of the
StatefulSets are kept, so delete the namespace to remove them as well), or
`kind delete cluster --name ecommerce`.

## Design choices

### Configuration

* **ConfigMap `app-config`** (`envFrom`) holds the Service names and ports, the
  database host names and names, the RabbitMQ host, the communication mode, the
  log level and the feature flags.
* **Secret `app-secrets`** holds the JWT key, the internal API key, and the
  PostgreSQL, RabbitMQ and seed account passwords.
* **Connection URLs** are composed in each Deployment with `$(VAR)`, for example
  `postgres://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@$(ORDER_DB_HOST):5432/$(ORDER_DB_NAME)`.
  No password is ever written in the ConfigMap.
* **Addresses** are Kubernetes Service names (`http://customer-service:3001`).
  They replace the container names of Docker Compose.
* **A Secret is only base64-encoded, not encrypted.** The values in
  `02-app-secrets.yaml` are test values.
* **Disabled in the cluster:** ELK and Jaeger are not deployed (they need
  several GB), so `LOGSTASH_ENABLED` and `TRACING_ENABLED` are `false`. Logs
  are read with `kubectl logs`, and every line carries a `pod` field.
* **Rate limiting:** `RATE_LIMIT_ENABLED` is `false`. The express-rate-limit
  counters are kept in memory per pod, so with N replicas each limit becomes N
  times higher. They would also turn the load test into HTTP 429 answers. A
  shared store such as Redis would be needed to enforce them across replicas.

### Replicas

| Component | Replicas | Reason |
|---|---|---|
| api-gateway | 2 | single entry point, no single point of failure |
| order-service | 3 (HPA 2 to 8) | most loaded service, orchestrates the others |
| auth-service | 2 | called by the gateway for **every** API request (`auth_request`) |
| customer, inventory, payment | 2 | synchronous dependencies of the order flow |
| shipping, notification | 1 | asynchronous consumers (RabbitMQ): a short outage only delays messages |
| PostgreSQL × 7, RabbitMQ | 1 (StatefulSet) | several replicas do not form a replicated cluster without extra configuration |

Running the services with several replicas is safe:

* Schema migrations hold a PostgreSQL advisory lock.
* The seed data is idempotent.
* Consumers of the same queue share its messages (competing consumers).
* The outbox relays lock their batches with `FOR UPDATE SKIP LOCKED`, so they do not publish the same rows.
* All consumers are idempotent.

### Resources

| Container | requests | limits |
|---|---|---|
| microservices | 100m CPU, 128 Mi | 500m CPU, 256 Mi |
| api-gateway | 100m, 32 Mi | 500m, 128 Mi |
| PostgreSQL | 50m, 64 Mi | 500m, 256 Mi |
| RabbitMQ | 100m, 256 Mi | 1 CPU, 512 Mi |

The requests are used to place the pods (about 2 CPU and 2.4 Gi in total). They
are also the reference of the HPA: 70 % of a 100m request is about 70m per
order pod. Above its CPU limit a container is throttled, and above its memory
limit it is OOM-killed and restarted.

### Probes

Each microservice exposes two distinct endpoints, from `packages/common/src/app.ts`.

| Probe | Endpoint | Checks | On failure |
|---|---|---|---|
| startup | `GET /health` | the server listens (after the DB connection and migration) | liveness/readiness wait; restart after 150 s |
| liveness | `GET /health` | the process answers, **no dependency check** | container restarted |
| readiness | `GET /ready` | database reachable (each check bounded to 2 s) | pod removed from the Service endpoints, **not** restarted |

* **The liveness probe never checks the database.** Otherwise a database outage
  would restart every replica in a loop and turn a local failure into a general
  one (T3).
* **RabbitMQ is not a readiness condition.** The transactional outbox keeps the
  events while it is down, so the services keep handling requests. It appears
  as `DEGRADED` in `/ready` and still returns 200.
* **The gateway's `GET /health`** aggregates the `/ready` endpoint of the 7
  services.

### Load balancing

* **The NGINX upstreams are Service names.** `order-service` is a single virtual
  IP, and kube-proxy spreads the **connections** over the ready pods.
* **The gateway does not keep upstream connections alive.** With keepalive,
  NGINX would reuse a few TCP connections, and each one stays pinned to the
  same pod.
* **Every response carries `X-Pod-Name`** (the pod name, through the Downward
  API), `X-App-Version` (the image version) and `X-Gateway-Pod`.

### Zero-downtime updates

* **Rolling update:** the strategy is `RollingUpdate` with `maxSurge: 1` and
  `maxUnavailable: 0`, so capacity never drops. An old pod is only removed once
  its replacement is Ready.
* **`preStop: sleep 5`:** the pod stays alive for 5 s after it leaves the
  endpoints, so kube-proxy and NGINX stop sending it requests before it stops.
* **Graceful shutdown:** on SIGTERM, in-flight requests finish before the
  server closes.

### NetworkPolicy (bonus)

The Payment pods accept connections from `order-service` only. Two more sources
are allowed:

* `api-gateway`, because it serves the `/api/payments` routes;
* `prometheus`, for the metrics.

Remove the gateway rule for the strict version. Enforcement depends on the CNI:

* Calico (`minikube start --cni=calico`, as used by `k8s-deploy.sh minikube`);
* the k3s network policy controller;
* kindnetd in recent kind versions.

## Useful commands

```bash
kubectl get pods,svc,deploy,sts,hpa -n ecommerce                # overview
kubectl describe pod <pod> -n ecommerce                         # events, probes
kubectl logs -f deploy/order-service -n ecommerce               # logs (one pod)
kubectl logs -l app=order-service -n ecommerce --prefix         # logs (all pods)
kubectl get endpointslices -l kubernetes.io/service-name=order-service -n ecommerce
kubectl top pods -n ecommerce                                   # CPU and memory (metrics-server)
kubectl get hpa,pods -n ecommerce -w                            # watch the autoscaling
kubectl set image deployment/order-service order-service=order-service:1.1 -n ecommerce
kubectl rollout status|history|undo deployment/order-service -n ecommerce
kubectl port-forward svc/order-service 3003:3003 -n ecommerce   # call a service directly
```

| Problem | Likely cause / fix |
|---|---|
| `ErrImagePull` / `ImagePullBackOff` | image not loaded into the cluster, or a different tag: `kind load docker-image order-service:1.0 --name ecommerce` |
| `CrashLoopBackOff` | read `kubectl logs <pod> --previous`: usually a missing variable in the ConfigMap/Secret |
| Running but never Ready | `/ready` fails: `kubectl describe pod`, then `kubectl port-forward pod/<pod> 3003` and `curl localhost:3003/ready` |
| HPA shows `<unknown>` | metrics-server missing (`kubectl top pods` fails) or no CPU request |
| Pods `Pending` | not enough memory on the node: lower the replicas/requests or give the cluster more memory |
| Gateway 502/503 | wrong Service name or port in `proxy_pass`, or no Ready pod behind the Service |
