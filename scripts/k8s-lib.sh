#!/usr/bin/env bash
# Shared helpers for the Phase 7 Kubernetes scripts (requires docker and kubectl,
# plus kind, k3d or minikube).

NS="${NS:-ecommerce}"
CLUSTER_NAME="${CLUSTER_NAME:-ecommerce}"
APP_SERVICES=(auth-service customer-service inventory-service order-service payment-service shipping-service notification-service)

kc() { kubectl -n "$NS" "$@"; }

# kind, k3d or minikube, from the current kubectl context
detect_tool() {
  case "$(kubectl config current-context 2>/dev/null)" in
    kind-*) echo kind ;;
    k3d-*) echo k3d ;;
    minikube) echo minikube ;;
    *) echo unknown ;;
  esac
}

# build_images VERSION SERVICE... : one image per service, tagged with an explicit version (never latest)
build_images() {
  local version=$1
  shift
  for service in "$@"; do
    echo "   docker build $service:$version"
    docker build -q --build-arg SERVICE="$service" --build-arg APP_VERSION="$version" -t "$service:$version" . >/dev/null
  done
}

# load_images TOOL IMAGE... : images built locally are not visible to the cluster until loaded
load_images() {
  local tool=$1
  shift
  case "$tool" in
    kind) kind load docker-image "$@" --name "$CLUSTER_NAME" ;;
    k3d) k3d image import "$@" -c "$CLUSTER_NAME" ;;
    minikube) for image in "$@"; do minikube image load "$image"; done ;;
    *) echo "unknown cluster tool '$tool' (expected kind, k3d or minikube)" >&2; return 1 ;;
  esac
}

# names of the Ready pods of a Deployment (label app=NAME)
ready_pods() {
  kc get pods -l "app=$1" -o json |
    jq -r '.items[] | select(.metadata.deletionTimestamp == null)
      | select(any(.status.conditions[]?; .type == "Ready" and .status == "True")) | .metadata.name'
}
ready_count() { ready_pods "$1" | grep -c . || true; }
