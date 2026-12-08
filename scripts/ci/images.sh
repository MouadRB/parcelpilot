#!/usr/bin/env bash
# Build, scan and push ParcelPilot images: REGISTRY/parcelpilot/<name>:<tag>.
#   scripts/ci/images.sh build TAG NAME...   docker build (storefront from ui/, the services from the root Dockerfile)
#   scripts/ci/images.sh scan  TAG NAME...   Trivy, HIGH and CRITICAL vulnerabilities, reports in trivy-reports/
#   scripts/ci/images.sh push  TAG NAME...   docker push (logs in first when REGISTRY is Amazon ECR)
# Environment: REGISTRY (required), AWS_REGION, TRIVY_EXIT_CODE (0 = report only, the mini-project
# setting; 1 = fail on findings), TRIVY_SEVERITY (default HIGH,CRITICAL), TRIVY_CACHE_DIR.
set -euo pipefail
cd "$(dirname "$0")/../.."
ACTION=${1:?usage: $0 build|scan|push TAG NAME...}
TAG=${2:?missing tag}
shift 2
(($# > 0)) || { echo "no image to $ACTION"; exit 0; }
: "${REGISTRY:?REGISTRY is required (e.g. <account>.dkr.ecr.us-east-1.amazonaws.com)}"
ref() { echo "$REGISTRY/parcelpilot/$1:$TAG"; }

case "$ACTION" in
  build)
    for name in "$@"; do
      echo "--- build $(ref "$name")"
      if [[ "$name" == storefront ]]; then
        docker build --pull --build-arg APP_VERSION="$TAG" -t "$(ref "$name")" ui
      else
        docker build --pull --build-arg SERVICE="$name" --build-arg APP_VERSION="$TAG" -t "$(ref "$name")" .
      fi
    done ;;
  scan)
    mkdir -p trivy-reports
    severity=${TRIVY_SEVERITY:-HIGH,CRITICAL}
    status=0
    for name in "$@"; do
      echo "--- trivy $(ref "$name") ($severity)"
      trivy image --quiet --cache-dir "${TRIVY_CACHE_DIR:-$HOME/.cache/trivy}" --severity "$severity" \
        --format json --output "trivy-reports/$name.json" "$(ref "$name")"
      trivy convert --format table --output "trivy-reports/$name.txt" "trivy-reports/$name.json"
      counts=$(jq -r '[.Results[]?.Vulnerabilities[]?.Severity] | "CRITICAL=\(map(select(. == "CRITICAL")) | length) HIGH=\(map(select(. == "HIGH")) | length)"' "trivy-reports/$name.json")
      echo "    $name: $counts"
      if [[ "${TRIVY_EXIT_CODE:-0}" != 0 && "$counts" != "CRITICAL=0 HIGH=0" ]]; then status=1; fi
    done
    exit $status ;;
  push)
    if [[ "$REGISTRY" == *.dkr.ecr.*.amazonaws.com ]]; then
      # 12-hour token from the instance role (LabRole): no registry password stored anywhere
      aws ecr get-login-password --region "${AWS_REGION:-us-east-1}" | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
    fi
    for name in "$@"; do echo "--- push $(ref "$name")"; docker push -q "$(ref "$name")"; done ;;
  *) echo "unknown action $ACTION" >&2; exit 1 ;;
esac
