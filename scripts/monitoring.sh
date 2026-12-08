#!/usr/bin/env bash
# Monitoring of ParcelPilot on the current cluster (Part 8): kube-prometheus-stack + our objects.
#
#   ./scripts/monitoring.sh install      Helm release "monitoring" (namespace monitoring), Grafana admin
#                                        secret, ServiceMonitor, PrometheusRule, 5 ParcelPilot dashboards
#   ./scripts/monitoring.sh status       pods, volumes, Prometheus targets of the 8 services, alerts
#   ./scripts/monitoring.sh test-alert   start a crash-looping pod, wait for PodCrashLooping to fire,
#                                        delete the pod, wait for the alert to resolve
#   ./scripts/monitoring.sh grafana      port-forward Grafana to http://localhost:3000 (admin password shown)
#   ./scripts/monitoring.sh prometheus   port-forward Prometheus to http://localhost:9090
#   ./scripts/monitoring.sh uninstall    helm uninstall + delete the volumes (EBS) and the namespace
set -euo pipefail
cd "$(dirname "$0")/.."
NS=monitoring
CHART_VERSION=93.10.0
PROM_SVC=monitoring-kube-prometheus-prometheus
ok() { printf '   \033[32m✔\033[0m %s\n' "$*"; }
fail() { printf '   \033[31m✘ %s\033[0m\n' "$*" >&2; exit 1; }
bold() { printf '\n\033[1m== %s ==\033[0m\n' "$*"; }

# PromQL query through the API server proxy (no port-forward needed)
promql() {
  kubectl get --raw "/api/v1/namespaces/$NS/services/$PROM_SVC:http-web/proxy/api/v1/query?query=$(jq -rn --arg q "$1" '$q|@uri')"
}
alert_state() { # alert_state NAME POD -> firing | pending | (empty)
  promql "ALERTS{alertname=\"$1\",pod=\"$2\"}" | jq -r '[.data.result[].metric.alertstate] | if index("firing") then "firing" elif index("pending") then "pending" else "" end'
}

install() {
  bold "1. Helm chart kube-prometheus-stack $CHART_VERSION"
  helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null 2>&1 || true
  helm repo update prometheus-community >/dev/null
  kubectl create namespace "$NS" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  if ! kubectl -n "$NS" get secret grafana-admin >/dev/null 2>&1; then
    kubectl -n "$NS" create secret generic grafana-admin \
      --from-literal=admin-user=admin --from-literal=admin-password="$(openssl rand -hex 12)" >/dev/null
    ok "Grafana admin password generated (secret grafana-admin)"
  fi
  helm upgrade --install monitoring prometheus-community/kube-prometheus-stack --version "$CHART_VERSION" \
    -n "$NS" -f monitoring/values.yaml --wait --timeout 10m >/dev/null
  ok "release monitoring deployed"
  bold "2. ParcelPilot objects: ServiceMonitor, PrometheusRule, dashboards"
  kubectl apply -k monitoring | sed 's/^/   /'
  status
}

status() {
  bold "Status"
  kubectl -n "$NS" get pods --no-headers | awk '{printf "   %-60s %s %s\n", $1, $2, $3}'
  kubectl -n "$NS" get pvc --no-headers -o custom-columns=N:.metadata.name,C:.spec.storageClassName,S:.status.capacity.storage,P:.status.phase | sed 's/^/   /'
  local up
  for _ in $(seq 20); do
    up=$(promql 'count(count by (job) (up{namespace="retail", job=~".+-service"} == 1))' | jq -r '.data.result[0].value[1] // 0')
    [[ "$up" == 8 ]] && break; sleep 6
  done
  [[ "$up" == 8 ]] && ok "Prometheus scrapes the 8 ParcelPilot services" || fail "only $up/8 ParcelPilot targets UP"
  ok "rules loaded: $(promql 'count(count by (alertname) (ALERTS)) or vector(0)' | jq -r '.data.result[0].value[1]') alerts active now"
}

test_alert() {
  bold "PodCrashLooping test"
  local pod=crasher
  kubectl -n retail delete pod "$pod" --ignore-not-found >/dev/null
  kubectl -n retail run "$pod" --image=busybox:1.37 --restart=Always --labels=purpose=alert-test -- sh -c 'echo crashing; exit 1' >/dev/null
  ok "pod retail/$pod started (exits immediately, Kubernetes restarts it)"
  local start=$SECONDS state=""
  until [[ "$state" == firing ]]; do
    ((SECONDS - start < 600)) || fail "alert did not fire within 10 minutes"
    sleep 15; state=$(alert_state PodCrashLooping "$pod")
    printf '   %4ss  pod %-18s alert %s\n' "$((SECONDS - start))" \
      "$(kubectl -n retail get pod "$pod" -o jsonpath='{.status.containerStatuses[0].state.waiting.reason}' 2>/dev/null)" "${state:-inactive}"
  done
  ok "PodCrashLooping FIRING after $((SECONDS - start)) s"
  kubectl -n retail delete pod "$pod" --wait=true >/dev/null
  start=$SECONDS
  until [[ -z "$(alert_state PodCrashLooping "$pod")" ]]; do
    ((SECONDS - start < 300)) || fail "alert did not resolve within 5 minutes"
    sleep 15
  done
  ok "pod deleted, alert RESOLVED after $((SECONDS - start)) s"
}

case "${1:-}" in
  install) install ;;
  status) status ;;
  test-alert) test_alert ;;
  grafana)
    echo "Grafana: http://localhost:3000  user admin  password $(kubectl -n "$NS" get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d)"
    kubectl -n "$NS" port-forward svc/monitoring-grafana 3000:80 ;;
  prometheus)
    echo "Prometheus: http://localhost:9090"
    kubectl -n "$NS" port-forward "svc/$PROM_SVC" 9090:9090 ;;
  uninstall)
    helm uninstall monitoring -n "$NS" --wait || true
    # volumes are not deleted by helm: delete the claims (gp3 reclaimPolicy Delete removes the EBS disks)
    kubectl -n "$NS" delete pvc --all --wait=true
    kubectl delete namespace "$NS" --wait=true
    ok "monitoring removed (release, volumes, namespace)" ;;
  *) echo "usage: $0 install|status|test-alert|grafana|prometheus|uninstall" >&2; exit 1 ;;
esac
