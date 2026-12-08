#!/usr/bin/env bash
# Prints the images to rebuild and redeploy, one per line (8 services + storefront).
#   scripts/ci/changed-services.sh auto <base commit> [head]   images touched between base and head
#   scripts/ci/changed-services.sh all                          every image
#   scripts/ci/changed-services.sh "order-service storefront"   an explicit list (validated)
# Rules for "auto": services/<name>/ -> <name>; ui/ -> storefront; the shared code and build files
# (packages/, Dockerfile, package*.json, tsconfig*) -> the 8 services; anything else (k8s/, docs/,
# terraform/, monitoring/...) -> nothing. No usable base commit (first build) -> every image.
set -euo pipefail
cd "$(dirname "$0")/../.."
SERVICES=(auth-service customer-service inventory-service order-service payment-service shipping-service notification-service cart-service)
ALL=("${SERVICES[@]}" storefront)
MODE=${1:-auto}
BASE=${2:-}
HEAD=${3:-HEAD}

print_all() { printf '%s\n' "${ALL[@]}"; }

case "$MODE" in
  all) print_all; exit 0 ;;
  auto) ;;
  *)
    for name in $MODE; do
      [[ " ${ALL[*]} " == *" $name "* ]] || { echo "unknown image: $name (expected one of: ${ALL[*]})" >&2; exit 1; }
      echo "$name"
    done
    exit 0 ;;
esac

if [[ -z "$BASE" ]] || ! git cat-file -e "$BASE^{commit}" 2>/dev/null; then print_all; exit 0; fi

declare -A selected=()
while IFS= read -r path; do
  case "$path" in
    services/*/*) name=${path#services/}; name=${name%%/*}; [[ " ${SERVICES[*]} " == *" $name "* ]] && selected[$name]=1 ;;
    ui/*) selected[storefront]=1 ;;
    packages/* | Dockerfile | .dockerignore | package.json | package-lock.json | tsconfig*.json)
      for name in "${SERVICES[@]}"; do selected[$name]=1; done ;;
  esac
done < <(git diff --name-only "$BASE" "$HEAD")
for name in "${ALL[@]}"; do [[ -n "${selected[$name]:-}" ]] && echo "$name"; done
exit 0
