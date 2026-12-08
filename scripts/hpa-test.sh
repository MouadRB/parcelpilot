#!/usr/bin/env bash
# Part 10: the storefront HorizontalPodAutoscaler (2 -> 5 replicas at 70% CPU) under real load.
#   ./scripts/hpa-test.sh            k6 load on the public URL, replicas recorded every 10 s
# Options: TARGET=60 (k6 virtual users), HOLD=4m, OUT=results/p10
# PASS when the HPA goes above its minimum under load, returns to it afterwards, and k6 stays under 1% errors.
# Evidence: $OUT/hpa-timeline.csv, $OUT/hpa-k6-summary.json, $OUT/hpa-events.txt
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/p10-lib.sh
URL=$(storefront_url)
MIN=$(kubectl -n "$NS" get hpa storefront -o jsonpath='{.spec.minReplicas}')
MAX=$(kubectl -n "$NS" get hpa storefront -o jsonpath='{.spec.maxReplicas}')

bold "HPA test on $(target): $URL (storefront $MIN-$MAX replicas)"
cpu=$(kubectl -n "$NS" get hpa storefront -o jsonpath='{.status.currentMetrics[0].resource.current.averageUtilization}')
[[ -n "$cpu" ]] || { bad "the HPA has no CPU metric yet (metrics-server?)"; exit 1; }
ok "HPA reads CPU: ${cpu}% of the request (target $(kubectl -n "$NS" get hpa storefront -o jsonpath='{.spec.metrics[0].resource.target.averageUtilization}')%)"

# a clean start: the HPA must be at its minimum, otherwise an earlier load (e.g. rollout-test.sh) is measured
deadline=$((SECONDS + 600))
until [[ "$(kubectl -n "$NS" get hpa storefront -o jsonpath='{.status.currentReplicas}')" == "$MIN" ]]; do
  ((SECONDS < deadline)) || { bad "still above $MIN replicas after 10 minutes: an earlier load is running"; exit 1; }
  info "waiting for the storefront to return to $MIN replicas before the test"
  sleep 20
done
ok "starting from $MIN replicas"

timeline="$OUT/hpa-timeline.csv"
echo "time,elapsed_s,current_replicas,desired_replicas,cpu_percent,ready_pods" >"$timeline"
start=$SECONDS
record() {
  while :; do
    # jsonpath prints no final newline: read then returns 1, which must not stop the recorder
    read -r cur des cpu < <(kubectl -n "$NS" get hpa storefront -o jsonpath='{.status.currentReplicas} {.status.desiredReplicas} {.status.currentMetrics[0].resource.current.averageUtilization}') || true
    ready=$(kubectl -n "$NS" get deploy storefront -o jsonpath='{.status.readyReplicas}' || true)
    echo "$(date +%T),$((SECONDS - start)),$cur,$des,${cpu:-},${ready:-0}" >>"$timeline"
    sleep 10
  done
}
record &
recorder=$!
trap 'kill $recorder 2>/dev/null || true' EXIT

info "k6: ramp to ${TARGET:-60} virtual users, hold ${HOLD:-4m} (progress in $OUT/hpa-k6.log)"
k6_status=0
k6 run --quiet -e BASE_URL="$URL" -e TARGET="${TARGET:-60}" -e HOLD="${HOLD:-4m}" -e RAMP="${RAMP:-1m}" \
  --summary-export "$OUT/hpa-k6-summary.json" k8s/loadtest/storefront.js >"$OUT/hpa-k6.log" 2>&1 || k6_status=$?
peak=$(tail -n +2 "$timeline" | cut -d, -f3 | sort -n | tail -1)
peak=${peak:-0}
ok "load finished after $((SECONDS - start)) s; peak $peak replicas"

info "waiting for the scale-down to $MIN replicas (stabilization window 120 s, then 1 pod per 30 s)"
deadline=$((SECONDS + 600))
until [[ "$(kubectl -n "$NS" get hpa storefront -o jsonpath='{.status.currentReplicas}')" == "$MIN" ]]; do
  ((SECONDS < deadline)) || break
  sleep 10
done
sleep 10
kill $recorder 2>/dev/null || true
final=$(kubectl -n "$NS" get hpa storefront -o jsonpath='{.status.currentReplicas}')
kubectl -n "$NS" describe hpa storefront | sed -n '/^Events:/,$p' >"$OUT/hpa-events.txt"

requests=$(jq -r '.metrics.http_reqs.count' "$OUT/hpa-k6-summary.json")
failed=$(jq -r '.metrics.http_req_failed.value // .metrics.http_req_failed.rate' "$OUT/hpa-k6-summary.json")
p95=$(jq -r '.metrics.http_req_duration["p(95)"]' "$OUT/hpa-k6-summary.json")
server_p95=$(jq -r '.metrics.http_req_waiting["p(95)"]' "$OUT/hpa-k6-summary.json")
received=$(jq -r '.metrics.data_received.rate' "$OUT/hpa-k6-summary.json")
rps=$(jq -r '.metrics.http_reqs.rate' "$OUT/hpa-k6-summary.json")
bold "Result"
info "$(awk -v n="$requests" -v r="$rps" -v f="$failed" -v p="$p95" -v sp="$server_p95" -v d="$received" \
  'BEGIN {printf "requests %d (%.0f/s), failed %.2f%%, server time p95 %.0f ms, total p95 %.0f ms (client download %.1f Mbit/s)", n, r, f * 100, sp, p, d * 8 / 1e6}')"
first_up=$(awk -F, -v m="$MIN" 'NR > 1 && $4 > m {print $2; exit}' "$timeline")
info "replicas: min $MIN, peak $peak, after the load $final; first scale-up decided ${first_up:-?} s after the load started"
info "timeline: $timeline"
grep -E "New size" "$OUT/hpa-events.txt" | sed 's/^ */   /' | tail -8
pass=true
((peak > MIN)) && ok "scaled up under load ($MIN -> $peak)" || { bad "never scaled above $MIN"; pass=false; }
[[ "$final" == "$MIN" ]] && ok "scaled back down to $MIN" || { bad "still $final replicas after 10 minutes"; pass=false; }
((k6_status == 0)) && ok "k6 thresholds met (errors < 1%, home page server time p95 < 2 s)" || { bad "k6 thresholds failed (exit $k6_status)"; pass=false; }
$pass && printf '\033[32mPASS\033[0m\n' || { printf '\033[31mFAIL\033[0m\n'; exit 1; }
