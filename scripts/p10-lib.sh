# Shared helpers of the Part 10 tests (sourced).
NS=${NS:-retail}
OUT=${OUT:-results/p10}
mkdir -p "$OUT"
ok()   { printf '   \033[32m✔\033[0m %s\n' "$*"; }
info() { printf '   %s\n' "$*"; }
bad()  { printf '   \033[31m✘\033[0m %s\n' "$*"; }
bold() { printf '\033[1m== %s ==\033[0m\n' "$*"; }

# public storefront URL: the AWS load balancer on EKS, the NodePort on kind (override with STOREFRONT_URL)
storefront_url() {
  if [[ -n "${STOREFRONT_URL:-}" ]]; then echo "$STOREFRONT_URL"; return; fi
  local host
  host=$(kubectl -n "$NS" get svc storefront -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)
  if [[ -n "$host" ]]; then echo "http://$host"; else echo "http://localhost:30080"; fi
}
target() { [[ "$(kubectl config current-context)" == kind-* ]] && echo kind || echo eks; }
