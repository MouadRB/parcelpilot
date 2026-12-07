#!/usr/bin/env bash
# Phase 7 - Task 7.1 to 7.7: creates a local cluster, builds and loads the
# versioned images, then deploys the whole system with the k8s/ manifests.
#
#   ./scripts/k8s-deploy.sh [kind|k3d|minikube]     (default: kind)
#
# Environment:
#   VERSION=1.0            image tag
#   OBSERVABILITY=false    skip the optional in-cluster Prometheus + Grafana
#
# Requires docker, kubectl, jq and the chosen cluster tool. Re-running it is
# safe: an existing cluster is reused and manifests are re-applied.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/k8s-lib.sh

TOOL=${1:-kind}
VERSION=${VERSION:-1.0}
OBSERVABILITY=${OBSERVABILITY:-true}
METRICS_SERVER_VERSION=v0.7.2
BOLD=$'\e[1m'; RESET=$'\e[0m'
step() { printf '\n%s== %s ==%s\n' "$BOLD" "$1" "$RESET"; }

for bin in docker kubectl jq "$TOOL"; do
  command -v "$bin" >/dev/null || { echo "missing required tool: $bin" >&2; exit 1; }
done

step "1. Cluster ($TOOL)"
case "$TOOL" in
  kind)
    kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME" ||
      kind create cluster --config k8s/cluster/kind-config.yaml
    kubectl config use-context "kind-$CLUSTER_NAME" >/dev/null
    ;;
  k3d)
    k3d cluster list "$CLUSTER_NAME" >/dev/null 2>&1 ||
      k3d cluster create "$CLUSTER_NAME" -p "30080:30080@server:0" -p "30030:30030@server:0" -p "30090:30090@server:0"
    kubectl config use-context "k3d-$CLUSTER_NAME" >/dev/null
    ;;
  minikube)
    minikube status >/dev/null 2>&1 || minikube start --memory=8192 --cpus=4 --cni=calico
    kubectl config use-context minikube >/dev/null
    ;;
  *) echo "usage: $0 [kind|k3d|minikube]" >&2; exit 1 ;;
esac
kubectl cluster-info | head -1

step "2. Build the images (tag $VERSION)"
build_images "$VERSION" "${APP_SERVICES[@]}"

step "3. Load the images into the cluster"
IMAGES=()
for service in "${APP_SERVICES[@]}"; do IMAGES+=("$service:$VERSION"); done
load_images "$TOOL" "${IMAGES[@]}"

step "4. metrics-server (required by the HPA)"
case "$TOOL" in
  minikube) minikube addons enable metrics-server ;;
  k3d) echo "   built into k3s" ;;
  kind)
    if ! kubectl get deployment metrics-server -n kube-system >/dev/null 2>&1; then
      kubectl apply -f "https://github.com/kubernetes-sigs/metrics-server/releases/download/$METRICS_SERVER_VERSION/components.yaml"
      # kind kubelets use self-signed certificates
      kubectl patch deployment metrics-server -n kube-system --type=json \
        -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
    fi
    ;;
esac

step "5. Deploy the system (kubectl apply -f k8s/)"
kubectl apply -f k8s/
if [[ "$VERSION" != "1.0" ]]; then
  for service in "${APP_SERVICES[@]}"; do kc set image "deployment/$service" "$service=$service:$VERSION"; done
fi

if [[ "$OBSERVABILITY" == "true" ]]; then
  step "6. Optional observability (Prometheus + Grafana)"
  kc create configmap grafana-dashboards --from-file=observability/grafana/dashboards --dry-run=client -o yaml | kubectl apply -f -
  kubectl apply -f k8s/observability/
fi

step "Waiting for the rollouts"
for sts in rabbitmq auth-db customer-db inventory-db order-db payment-db shipping-db notification-db; do
  kc rollout status "statefulset/$sts" --timeout=300s
done
for deploy in "${APP_SERVICES[@]}" api-gateway; do
  kc rollout status "deployment/$deploy" --timeout=300s
done
kc get pods -o wide

cat <<EOF

${BOLD}The system is deployed in the namespace $NS.${RESET}
  Gateway:    kubectl port-forward svc/api-gateway 8080:80 -n $NS   -> http://localhost:8080/health
              (kind/k3d: also http://localhost:30080 through the NodePort)
  Tests:      ./scripts/k8s-tests.sh                (T1 to T6)
  Load test:  see k8s/loadtest/charge.js
EOF
if [[ "$OBSERVABILITY" == "true" ]]; then
  echo "  Grafana:    http://localhost:30030 (admin / admin), or kubectl port-forward svc/grafana 3000:3000 -n $NS"
fi
