# ParcelPilot on Kubernetes

Manifests are organised with **Kustomize** (built into `kubectl`): one environment-independent
`base/` and one **overlay** per target cluster.

```
k8s/
├── base/                      every object, no environment details
│   ├── namespace.yaml         namespace "retail"
│   ├── config/                app-config ConfigMap (non-sensitive settings)
│   ├── data/                  PostgreSQL (1 server, 7 databases) · RabbitMQ — StatefulSets + volumes
│   ├── services/              8 microservices — Deployment + ClusterIP Service each
│   ├── edge/                  API gateway (internal) · storefront (public) + HPA 2–5
│   └── policies/              NetworkPolicy isolating the payment-service
├── overlays/
│   ├── kind/                  local rehearsal: DynamoDB Local, NodePort 30080, local images
│   └── eks/                   AWS: images from ECR, gp3 default StorageClass, LoadBalancer
├── cluster/kind-config.yaml   kind cluster: 1 control plane + 2 workers
└── loadtest/charge.js         k6 load test (autoscaling)
```

Each overlay generates the `app-secrets` Secret from a git-ignored `secrets.env`
(`scripts/k8s-secrets.sh <overlay>` creates it with random values).

## Deployment pipeline

```bash
./scripts/k8s-deploy.sh kind    # cluster, images, metrics-server, secrets, staged apply
./scripts/k8s-smoke.sh          # end-to-end check through the storefront
./scripts/k8s-tests.sh T1 T2 T3 T5 T6 GATEWAY=http://localhost:18080   # resilience tests
```

Every object carries a `tier` label. The pipeline applies the tiers in dependency order and
waits for each one to be Ready before the next:

| Stage | Tier | Objects | Gate |
|---|---|---|---|
| 6 | `config` | Namespace, app-config, app-secrets | validated server-side (dry run) |
| 7 | `data` | PostgreSQL, RabbitMQ (+ DynamoDB Local on kind) | StatefulSets ready |
| 8 | `backend` | 8 microservices, payment NetworkPolicy | every Deployment rolled out |
| 9 | `edge` | API gateway, storefront, HPA | gateway and storefront rolled out |

Traffic path: browser → storefront Service (NodePort / AWS load balancer) → storefront pods
(Next.js) → `api-gateway` ClusterIP → NGINX (JWT check) → service ClusterIPs → pods →
PostgreSQL / RabbitMQ / DynamoDB.

## Conventions

- Service-to-service URLs are fully qualified (`*.retail.svc.cluster.local`): the shared HTTP
  client resolves names without the resolv.conf search domains.
- Probes: `startupProbe` and `livenessProbe` on `/health` (process only), `readinessProbe` on
  `/ready` (dependencies). Rolling updates use `maxSurge: 1, maxUnavailable: 0` and a 5 s `preStop`.
- Pods run as non-root, without privilege escalation, with all capabilities dropped and a
  read-only root filesystem (`/tmp` and the Next.js cache are `emptyDir` volumes).
- Any change to `gateway/nginx.conf` (Docker Compose) must be mirrored in
  `base/edge/api-gateway.yaml`.
