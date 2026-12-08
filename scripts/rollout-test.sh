#!/usr/bin/env bash
# Part 10: zero-downtime rolling update of the storefront, then rollback, under continuous traffic.
#   ./scripts/rollout-test.sh
# 1. builds a new storefront image whose /healthz reports a new version (pushed to ECR on EKS, loaded on kind)
# 2. 4 clients request /healthz and / without pause, recording status and version of every answer
# 3. kubectl set image -> rollout status (maxUnavailable 0, readiness probe, preStop drain)
# 4. kubectl rollout undo -> rollout status: the previous version serves again
# PASS when no request failed, the new version served traffic, and the final version is the original one.
# Evidence: $OUT/rollout-requests.log (time_ms status version path), $OUT/rollout-summary.txt
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/p10-lib.sh
URL=$(storefront_url)
TARGET=$(target)
TAG="rollout-$(date +%H%M%S)"
LOG="$OUT/rollout-requests.log"

bold "Rolling update + rollback on $TARGET: $URL"
original_image=$(kubectl -n "$NS" get deploy storefront -o jsonpath='{.spec.template.spec.containers[0].image}')
original_version=$(curl -fsS "$URL/healthz" | jq -r '.version // "none"')
info "now serving: $original_image (version $original_version)"

# ---- 1. new image
if [[ "$TARGET" == kind ]]; then
  REGISTRY=kind.local
  REGISTRY=$REGISTRY scripts/ci/images.sh build "$TAG" storefront >"$OUT/rollout-build.log" 2>&1
  kind load docker-image --name parcelpilot "$REGISTRY/parcelpilot/storefront:$TAG" >/dev/null
else
  REGISTRY="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.${AWS_REGION:-us-east-1}.amazonaws.com"
  { REGISTRY=$REGISTRY scripts/ci/images.sh build "$TAG" storefront && REGISTRY=$REGISTRY scripts/ci/images.sh push "$TAG" storefront; } >"$OUT/rollout-build.log" 2>&1
fi
new_image="$REGISTRY/parcelpilot/storefront:$TAG"
ok "new image $new_image (APP_VERSION=$TAG)"

# ---- 2. continuous traffic
: >"$LOG"
client() {
  local path
  while [[ -f "$OUT/.traffic" ]]; do
    for path in /healthz /; do
      local body code version
      body=$(curl -s -m 5 -w '\n%{http_code}' "$URL$path" || printf '\n000')
      code=${body##*$'\n'}
      version=-
      [[ "$path" == /healthz && "$code" == 200 ]] && version=$(head -n -1 <<<"$body" | jq -r '.version // "none"' 2>/dev/null || echo -)
      echo "$(date +%s%3N) $code $version $path" >>"$LOG"
    done
  done
}
touch "$OUT/.traffic"
pids=()
for _ in 1 2 3 4; do client & pids+=($!); done
trap 'rm -f "$OUT/.traffic"; kill "${pids[@]}" 2>/dev/null || true' EXIT
sleep 10
ok "traffic running: 4 clients ($(wc -l <"$LOG") requests in the first 10 s)"

# ---- 3. rolling update
traffic_t0=$(awk 'NR == 1 || $1 < m {m = $1} END {print m}' "$LOG")
update_at=$(awk -v a="$(date +%s%3N)" -v b="$traffic_t0" 'BEGIN {printf "%.1f", (a - b) / 1000}')
t0=$(date +%s)
kubectl -n "$NS" set image deploy/storefront storefront="$new_image" >/dev/null
kubectl -n "$NS" annotate deploy/storefront kubernetes.io/change-cause="P10 rollout test: $new_image" --overwrite >/dev/null
kubectl -n "$NS" rollout status deploy/storefront --timeout=300s >/dev/null
ok "rolled out to $TAG in $(($(date +%s) - t0)) s"
sleep 15
served=$(curl -fsS "$URL/healthz" | jq -r .version)
[[ "$served" == "$TAG" ]] && ok "/healthz reports $served" || bad "/healthz reports $served, expected $TAG"

# ---- 4. rollback
undo_at=$(awk -v a="$(date +%s%3N)" -v b="$traffic_t0" 'BEGIN {printf "%.1f", (a - b) / 1000}')
t0=$(date +%s)
kubectl -n "$NS" rollout undo deploy/storefront >/dev/null
kubectl -n "$NS" rollout status deploy/storefront --timeout=300s >/dev/null
ok "rolled back in $(($(date +%s) - t0)) s"
sleep 15
rm -f "$OUT/.traffic"
wait "${pids[@]}" 2>/dev/null || true
trap - EXIT
final_image=$(kubectl -n "$NS" get deploy storefront -o jsonpath='{.spec.template.spec.containers[0].image}')
final_version=$(curl -fsS "$URL/healthz" | jq -r '.version // "none"')

# ---- result
total=$(wc -l <"$LOG")
failed=$(awk '$2 != 200' "$LOG" | wc -l)
# per version: answers, first and last answer (seconds after the traffic started). During each rollout old and
# new pods answer side by side for a few seconds, which is what a rolling update is.
sequence=$(sort -n "$LOG" | awk 'NR == 1 {t0 = $1} $3 != "-" {
    if (!($3 in n)) {order[++k] = $3; first[$3] = $1}
    n[$3]++; last[$3] = $1}
  END {for (i = 1; i <= k; i++) { v = order[i]
    printf "%s%s: %d answers, from %.1f s to %.1f s", (i > 1 ? "; " : ""), v, n[v], (first[v] - t0) / 1000, (last[v] - t0) / 1000 }}')
new_answers=$(awk -v t="$TAG" '$3 == t' "$LOG" | wc -l)
{
  echo "target: $TARGET  url: $URL"
  echo "original: $original_image (version $original_version)"
  echo "update:   $new_image"
  echo "final:    $final_image (version $final_version)"
  echo "requests: $total, failed (status != 200): $failed, answered by the new version: $new_answers"
  echo "versions: $sequence"
  echo "update started at $update_at s, rollback started at $undo_at s"
  echo; kubectl -n "$NS" rollout history deploy/storefront | tail -4
} | tee "$OUT/rollout-summary.txt" | sed 's/^/   /'
awk '$2 != 200' "$LOG" | head -5 | sed 's/^/   failed: /'

pass=true
((failed == 0)) && ok "zero failed requests during update and rollback" || { bad "$failed failed requests"; pass=false; }
((new_answers > 0)) && ok "the new version served $new_answers requests" || { bad "the new version never answered"; pass=false; }
[[ "$final_image" == "$original_image" && "$final_version" == "$original_version" ]] &&
  ok "rollback restored $original_version" || { bad "final $final_image ($final_version) != original"; pass=false; }
$pass && printf '\033[32mPASS\033[0m\n' || { printf '\033[31mFAIL\033[0m\n'; exit 1; }
