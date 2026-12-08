#!/usr/bin/env bash
# Shared helpers for the Kubernetes scripts (docker, kubectl and kind; see mise.toml).

NS="${NS:-retail}"
CLUSTER_NAME="${CLUSTER_NAME:-parcelpilot}"
APP_SERVICES=(auth-service customer-service inventory-service order-service payment-service shipping-service notification-service cart-service)
EDGE_DEPLOYMENTS=(api-gateway storefront)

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

# build_images VERSION NAME... : parcelpilot/<name>:<version>; "storefront" is built from ui/
build_images() {
  local version=$1
  shift
  for name in "$@"; do
    echo "   docker build parcelpilot/$name:$version"
    if [[ "$name" == storefront ]]; then
      docker build -q --build-arg APP_VERSION="$version" -t "parcelpilot/$name:$version" ui >/dev/null
    else
      docker build -q --build-arg SERVICE="$name" --build-arg APP_VERSION="$version" -t "parcelpilot/$name:$version" . >/dev/null
    fi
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

# admin credentials of the deployed environment (config + generated secrets)
ADMIN_EMAIL=$(kubectl -n "$NS" get configmap app-config -o jsonpath='{.data.ADMIN_EMAIL}' 2>/dev/null || echo admin@parcelpilot.local)
# overlay of the current cluster: eks for the eks-* context, kind otherwise (K8S_OVERLAY overrides)
[[ -z "${K8S_OVERLAY:-}" && "$(kubectl config current-context 2>/dev/null)" == eks-* ]] && K8S_OVERLAY=eks
ADMIN_SECRETS_FILE="$(dirname "${BASH_SOURCE[0]}")/../k8s/overlays/${K8S_OVERLAY:-kind}/secrets.env"
[[ -f "$ADMIN_SECRETS_FILE" ]] && ADMIN_PASSWORD=$(sed -n 's/^ADMIN_PASSWORD=//p' "$ADMIN_SECRETS_FILE")
export ADMIN_EMAIL ADMIN_PASSWORD
