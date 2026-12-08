#!/usr/bin/env bash
# ParcelPilot Kubernetes deployment pipeline: kind (local rehearsal) or Amazon EKS.
#
#   ./scripts/k8s-deploy.sh kind           create the cluster, build, load, deploy (≈10 min first time)
#   ./scripts/k8s-deploy.sh eks            build, push to ECR, deploy on eks-parcelpilot
#   SKIP_BUILD=true ./scripts/k8s-deploy.sh kind|eks   re-apply manifests only
#
# Stages: 1 cluster · 2 images · 3 metrics-server · 4 secrets · 5 render + validate
#         6 config · 7 data tier · 8 backend · 9 edge · summary
# Each stage applies only the objects labelled with its tier and waits until they are Ready,
# so a failure stops the pipeline at the layer that broke.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/k8s-lib.sh

TARGET=${1:-kind}
case "$TARGET" in kind | eks) ;; *) echo "usage: $0 kind|eks" >&2; exit 1 ;; esac
OVERLAY=k8s/overlays/$TARGET
export K8S_OVERLAY=$TARGET
VERSION=${VERSION:-1.0}
METRICS_SERVER_VERSION=v0.9.1
REGION=${AWS_REGION:-us-east-1}
EKS_CLUSTER=eks-parcelpilot
BOLD=$'\e[1m'; RESET=$'\e[0m'
step() { printf '\n%s== %s ==%s\n' "$BOLD" "$1" "$RESET"; }
TOOLS=(docker kubectl jq openssl); [[ "$TARGET" == kind ]] && TOOLS+=(kind) || TOOLS+=(aws)
for bin in "${TOOLS[@]}"; do command -v "$bin" >/dev/null || { echo "missing tool: $bin (run: mise install)" >&2; exit 1; }; done

if [[ "$TARGET" == kind ]]; then
  step "1. Cluster (kind: 1 control plane + 2 workers sized like EKS t3.medium nodes)"
  if ! kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME"; then
    KIND_CONFIG=$(mktemp --suffix=.yaml)
    scripts/k8s-kind-config.sh >"$KIND_CONFIG"
    kind create cluster --config "$KIND_CONFIG"
    rm -f "$KIND_CONFIG"
  fi
  kubectl config use-context "kind-$CLUSTER_NAME" >/dev/null
else
  step "1. Cluster (Amazon EKS $EKS_CLUSTER, created by Terraform: ./scripts/infra.sh up)"
  ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
  REGISTRY="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"
  aws eks update-kubeconfig --region "$REGION" --name "$EKS_CLUSTER" --alias "$EKS_CLUSTER" >/dev/null
  kubectl config use-context "$EKS_CLUSTER" >/dev/null
fi
kubectl get nodes -o wide | sed 's/^/   /'

IMAGES=()
for name in "${APP_SERVICES[@]}" storefront; do IMAGES+=("parcelpilot/$name:$VERSION"); done
if [[ "$TARGET" == kind ]]; then
  step "2. Images (parcelpilot/*:$VERSION built locally, loaded into the nodes)"
  if [[ "${SKIP_BUILD:-false}" != true ]]; then
    build_images "$VERSION" "${APP_SERVICES[@]}" storefront
    # only our own (single-platform) images are loaded; the nodes pull the public multi-platform
    # images (postgres, rabbitmq, nginx, dynamodb-local) themselves, as EKS nodes will
    load_images kind "${IMAGES[@]}" >/dev/null
    echo "   loaded ${#IMAGES[@]} ParcelPilot images into the kind nodes"
  fi
else
  step "2. Images (parcelpilot/*:$VERSION built locally, pushed to Amazon ECR $REGISTRY)"
  if [[ "${SKIP_BUILD:-false}" != true ]]; then
    build_images "$VERSION" "${APP_SERVICES[@]}" storefront
    # short-lived ECR token (12 h) from the lab credentials: no registry password is stored
    aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
    for image in "${IMAGES[@]}"; do
      docker tag "$image" "$REGISTRY/$image"
      docker push -q "$REGISTRY/$image" >/dev/null
      echo "   pushed $REGISTRY/$image"
    done
  fi
fi

step "3. metrics-server (resource metrics for the HorizontalPodAutoscaler)"
if [[ "$TARGET" == eks ]]; then
  echo "   installed by Terraform as an EKS add-on"
elif ! kubectl get deployment metrics-server -n kube-system >/dev/null 2>&1; then
  kubectl apply -f "https://github.com/kubernetes-sigs/metrics-server/releases/download/$METRICS_SERVER_VERSION/components.yaml" >/dev/null
  # kind kubelets use self-signed certificates
  kubectl patch deployment metrics-server -n kube-system --type=json \
    -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]' >/dev/null
fi
kubectl -n kube-system rollout status deployment/metrics-server --timeout=180s | sed 's/^/   /'

step "4. Secrets (generated once per environment, never committed)"
scripts/k8s-secrets.sh "$TARGET"

step "5. Render the manifests (kustomize: base + $TARGET overlay)"
RENDERED=$(mktemp --suffix=.yaml)
kubectl kustomize "$OVERLAY" >"$RENDERED"
# the EKS overlay names images ACCOUNT_ID.dkr.ecr...: the account id is filled in here, never stored in Git
[[ "$TARGET" == eks ]] && sed -i "s/ACCOUNT_ID\.dkr\.ecr/$ACCOUNT_ID.dkr.ecr/g" "$RENDERED"
echo "   $(grep -c '^kind:' "$RENDERED") objects rendered from $OVERLAY"
kubectl apply --dry-run=client -f "$RENDERED" >/dev/null
echo "   client-side validation passed"

apply_tier() { kubectl apply -f "$RENDERED" -l "tier=$1" | sed 's/^/   /'; }

step "6. Config tier: namespace, ConfigMaps, Secret (+ server-side validation of everything)"
apply_tier config
# the namespace exists now: the API server validates every object without creating it
kubectl apply --dry-run=server -f "$RENDERED" >/dev/null
echo "   server-side validation of all objects passed"

step "7. Data tier: PostgreSQL, RabbitMQ (+ DynamoDB Local on kind)"
apply_tier data
kc rollout status statefulset/postgres --timeout=300s | sed 's/^/   /'
kc rollout status statefulset/rabbitmq --timeout=300s | sed 's/^/   /'
[[ "$TARGET" == kind ]] && kc rollout status deployment/dynamodb-local --timeout=180s | sed 's/^/   /'

step "8. Backend tier: 8 microservices"
apply_tier backend
for deploy in "${APP_SERVICES[@]}"; do kc rollout status "deployment/$deploy" --timeout=300s | sed 's/^/   /'; done

step "9. Edge tier: API gateway, storefront and its autoscaler"
apply_tier edge
for deploy in "${EDGE_DEPLOYMENTS[@]}"; do kc rollout status "deployment/$deploy" --timeout=300s | sed 's/^/   /'; done

rm -f "$RENDERED"

step "Summary"
kc get pods -o wide | sed 's/^/   /'
if [[ "$TARGET" == eks ]]; then
  for _ in $(seq 60); do
    LB=$(kc get svc storefront -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
    [[ -n "$LB" ]] && break; sleep 5
  done
  URL="http://${LB:-<pending>}"
else
  URL=http://localhost:30080
fi
cat <<SUMMARY

${BOLD}ParcelPilot is deployed in the namespace $NS ($TARGET).${RESET}
  Storefront: $URL   (a new AWS load balancer needs 2-3 minutes before its DNS name answers)
  Smoke test: STOREFRONT=$URL ./scripts/k8s-smoke.sh
  Admin:      $ADMIN_EMAIL / see $OVERLAY/secrets.env
SUMMARY
