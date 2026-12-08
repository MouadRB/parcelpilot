#!/usr/bin/env bash
# Rolling update of ParcelPilot deployments to REGISTRY/parcelpilot/<name>:TAG, then a smoke check.
#   scripts/ci/deploy.sh TAG NAME...
# Uses the restricted kubeconfig of the jenkins-deployer ServiceAccount (k8s/ci/jenkins-deployer.yaml):
# KUBECONFIG if the file exists, otherwise fetched from SSM Parameter Store (KUBECONFIG_SSM_PARAM).
# A rollout that does not become Ready in ROLLOUT_TIMEOUT is rolled back and the script fails.
set -euo pipefail
cd "$(dirname "$0")/../.."
TAG=${1:?usage: $0 TAG NAME...}
shift
(($# > 0)) || { echo "nothing to deploy"; exit 0; }
: "${REGISTRY:?REGISTRY is required}"
NS=${NS:-retail}
TIMEOUT=${ROLLOUT_TIMEOUT:-180s}
export KUBECONFIG=${KUBECONFIG:-$PWD/.kubeconfig-deployer}

if [[ ! -s "$KUBECONFIG" ]]; then
  : "${KUBECONFIG_SSM_PARAM:?no kubeconfig file and KUBECONFIG_SSM_PARAM not set}"
  (umask 077; aws ssm get-parameter --name "$KUBECONFIG_SSM_PARAM" --with-decryption \
    --query Parameter.Value --output text >"$KUBECONFIG")
fi
kubectl -n "$NS" auth can-i patch deployments >/dev/null || { echo "the deployer cannot patch deployments in $NS" >&2; exit 1; }

failed=()
for name in "$@"; do
  image="$REGISTRY/parcelpilot/$name:$TAG"
  echo "--- deploy $name -> $image"
  kubectl -n "$NS" set image "deployment/$name" "$name=$image"
  kubectl -n "$NS" annotate "deployment/$name" kubernetes.io/change-cause="CI ${BUILD_URL:-local}: $image" --overwrite >/dev/null
  if ! kubectl -n "$NS" rollout status "deployment/$name" --timeout="$TIMEOUT"; then
    echo "!!! $name did not become Ready in $TIMEOUT: rolling back"
    kubectl -n "$NS" rollout undo "deployment/$name"
    kubectl -n "$NS" rollout status "deployment/$name" --timeout="$TIMEOUT" || true
    failed+=("$name")
  fi
done
((${#failed[@]} == 0)) || { echo "rolled back: ${failed[*]}" >&2; exit 1; }

# smoke check through the public entry point (LoadBalancer on EKS, skipped when not reachable)
host=$(kubectl -n "$NS" get svc storefront -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)
url=${STOREFRONT_URL:-${host:+http://$host}}
if [[ -n "$url" ]]; then
  for path in /healthz /api/catalog/products; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --retry 5 --retry-delay 3 --retry-all-errors "$url$path")
    echo "    smoke $url$path -> $code"
    [[ "$code" == 200 ]] || { echo "smoke check failed" >&2; exit 1; }
  done
fi
kubectl -n "$NS" get deploy "$@" -o custom-columns=DEPLOYMENT:.metadata.name,READY:.status.readyReplicas,IMAGE:.spec.template.spec.containers[0].image
