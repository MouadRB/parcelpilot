#!/usr/bin/env bash
# ParcelPilot Kubernetes deployment pipeline (local rehearsal on kind).
#
#   ./scripts/k8s-deploy.sh kind           create the cluster, build, load, deploy (≈10 min first time)
#   SKIP_BUILD=true ./scripts/k8s-deploy.sh kind   re-apply manifests only
#
# Stages: 1 cluster · 2 images · 3 metrics-server · 4 secrets · 5 render + validate
#         6 config · 7 data tier · 8 backend · 9 edge · summary
# Each stage applies only the objects labelled with its tier and waits until they are Ready,
# so a failure stops the pipeline at the layer that broke. The EKS variant (overlays/eks,
# images in ECR) is deployed in P6.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/k8s-lib.sh

TARGET=${1:-kind}
[[ "$TARGET" == kind ]] || { echo "usage: $0 kind   (EKS deployment comes with P6)" >&2; exit 1; }
OVERLAY=k8s/overlays/kind
VERSION=1.0
METRICS_SERVER_VERSION=v0.9.1
BOLD=$'\e[1m'; RESET=$'\e[0m'
step() { printf '\n%s== %s ==%s\n' "$BOLD" "$1" "$RESET"; }
for bin in docker kubectl kind jq openssl; do command -v "$bin" >/dev/null || { echo "missing tool: $bin (run: mise install)" >&2; exit 1; }; done

step "1. Cluster (kind: 1 control plane + 2 workers sized like EKS t3.medium nodes)"
if ! kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME"; then
  KIND_CONFIG=$(mktemp --suffix=.yaml)
  scripts/k8s-kind-config.sh >"$KIND_CONFIG"
  kind create cluster --config "$KIND_CONFIG"
  rm -f "$KIND_CONFIG"
fi
kubectl config use-context "kind-$CLUSTER_NAME" >/dev/null
kubectl get nodes -o wide | sed 's/^/   /'

step "2. Images (parcelpilot/*:$VERSION built locally, loaded into the nodes)"
if [[ "${SKIP_BUILD:-false}" != true ]]; then
  build_images "$VERSION" "${APP_SERVICES[@]}" storefront
  # only our own (single-platform) images are loaded; the nodes pull the public multi-platform
  # images (postgres, rabbitmq, nginx, dynamodb-local) themselves, as EKS nodes will
  IMAGES=()
  for name in "${APP_SERVICES[@]}" storefront; do IMAGES+=("parcelpilot/$name:$VERSION"); done
  load_images kind "${IMAGES[@]}" >/dev/null
  echo "   loaded ${#IMAGES[@]} ParcelPilot images into the kind nodes"
fi

step "3. metrics-server (resource metrics for the HorizontalPodAutoscaler)"
if ! kubectl get deployment metrics-server -n kube-system >/dev/null 2>&1; then
  kubectl apply -f "https://github.com/kubernetes-sigs/metrics-server/releases/download/$METRICS_SERVER_VERSION/components.yaml" >/dev/null
  # kind kubelets use self-signed certificates
  kubectl patch deployment metrics-server -n kube-system --type=json \
    -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]' >/dev/null
fi
echo "   metrics-server installed"

step "4. Secrets (generated once per environment, never committed)"
scripts/k8s-secrets.sh kind

step "5. Render the manifests (kustomize: base + kind overlay)"
RENDERED=$(mktemp --suffix=.yaml)
kubectl kustomize "$OVERLAY" >"$RENDERED"
echo "   $(grep -c '^kind:' "$RENDERED") objects rendered from $OVERLAY"
kubectl apply --dry-run=client -f "$RENDERED" >/dev/null
echo "   client-side validation passed"

apply_tier() { kubectl apply -k "$OVERLAY" -l "tier=$1" | sed 's/^/   /'; }

step "6. Config tier: namespace, ConfigMaps, Secret (+ server-side validation of everything)"
apply_tier config
# the namespace exists now: the API server validates every object without creating it
kubectl apply --dry-run=server -f "$RENDERED" >/dev/null
echo "   server-side validation of all objects passed"
rm -f "$RENDERED"

step "7. Data tier: PostgreSQL, RabbitMQ, DynamoDB Local"
apply_tier data
kc rollout status statefulset/postgres --timeout=300s | sed 's/^/   /'
kc rollout status statefulset/rabbitmq --timeout=300s | sed 's/^/   /'
kc rollout status deployment/dynamodb-local --timeout=180s | sed 's/^/   /'

step "8. Backend tier: 8 microservices"
apply_tier backend
for deploy in "${APP_SERVICES[@]}"; do kc rollout status "deployment/$deploy" --timeout=300s | sed 's/^/   /'; done

step "9. Edge tier: API gateway, storefront and its autoscaler"
apply_tier edge
for deploy in "${EDGE_DEPLOYMENTS[@]}"; do kc rollout status "deployment/$deploy" --timeout=300s | sed 's/^/   /'; done

step "Summary"
kc get pods -o wide | sed 's/^/   /'
cat <<SUMMARY

${BOLD}ParcelPilot is deployed in the namespace $NS.${RESET}
  Storefront: http://localhost:30080
  Smoke test: ./scripts/k8s-smoke.sh
  Admin:      $ADMIN_EMAIL / see k8s/overlays/kind/secrets.env
SUMMARY
