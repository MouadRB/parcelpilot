#!/usr/bin/env bash
# Capacity study for 2 x t3.medium worker nodes (P3), on the kind cluster created by
# k8s-deploy.sh (its kubelets are sized like EKS t3.medium nodes, see k8s-kind-config.sh).
#
#   ./scripts/k8s-capacity.sh report          pods / CPU / memory requested vs allocatable, per worker
#   ./scripts/k8s-capacity.sh peak            simulate the peak on EKS (below), then report Pending pods
#   ./scripts/k8s-capacity.sh cleanup         remove the simulation, storefront HPA back to 2-5
#   ./scripts/k8s-capacity.sh max-pods N      change the kubelets' pod limit (17 = default VPC CNI,
#                                             110 = VPC CNI prefix delegation)
#
# Peak = ParcelPilot (15 pods on EKS) + AWS system pods that kind does not run (EBS CSI driver,
# 2 CoreDNS replicas on the workers) + the P8 monitoring stack + the storefront HPA at its maximum
# (5 replicas) + one rolling update in progress (maxSurge 1). Simulated pods run the 300 kB
# `pause` container with the CPU/memory requests of the real components.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/k8s-lib.sh
SIM_NS=capacity-sim

report() {
  kubectl get pods -A --field-selector=status.phase!=Succeeded,status.phase!=Failed -o json >/tmp/capacity-pods.json
  printf '\n   %-22s %8s %16s %18s\n' NODE PODS "CPU REQUESTS" "MEMORY REQUESTS"
  for node in $(kubectl get nodes -l '!node-role.kubernetes.io/control-plane' -o jsonpath='{.items[*].metadata.name}'); do
    kubectl get node "$node" -o json | jq -r --slurpfile pods /tmp/capacity-pods.json --arg node "$node" '
      def cpu: if . == null then 0 elif test("m$") then (.[:-1] | tonumber) else (tonumber * 1000) end;
      def mem: if . == null then 0 elif test("Ki$") then (.[:-2] | tonumber / 1024) elif test("Mi$") then (.[:-2] | tonumber)
               elif test("Gi$") then (.[:-2] | tonumber * 1024) else (tonumber / 1048576) end;
      [$pods[0].items[] | select(.spec.nodeName == $node)] as $p
      | ($p | length) as $n
      | ([$p[].spec.containers[].resources.requests.cpu | cpu] | add // 0) as $c
      | ([$p[].spec.containers[].resources.requests.memory | mem] | add // 0) as $m
      | (.status.allocatable.cpu | cpu) as $ac | (.status.allocatable.memory | mem) as $am | (.status.allocatable.pods | tonumber) as $ap
      | "   \($node | .[0:22] | . + " " * (22 - length)) \($n)/\($ap) \(" " * 0)  \($c | floor)m/\($ac | floor)m (\($c / $ac * 100 | floor)%)   \($m | floor)Mi/\($am | floor)Mi (\($m / $am * 100 | floor)%)"'
  done
  local pending
  pending=$(jq -r '.items[] | select(.status.phase == "Pending") | "\(.metadata.namespace)/\(.metadata.name)"' /tmp/capacity-pods.json)
  printf '   Pending pods: %s\n' "$( [[ -z "$pending" ]] && echo none || echo "$pending" | wc -l)"
  [[ -n "$pending" ]] && echo "$pending" | sed 's/^/     - /' || true
}

simulation() {
  cat <<'YAML'
# ---- AWS system pods that run on EKS workers but not on kind workers
apiVersion: apps/v1
kind: DaemonSet
metadata: { name: sim-ebs-csi-node, namespace: kube-system, labels: { capacity-sim: "true" } }
spec:
  selector: { matchLabels: { app: sim-ebs-csi-node } }
  template:
    metadata: { labels: { app: sim-ebs-csi-node } }
    spec:
      priorityClassName: system-node-critical
      nodeSelector: { node-role.kubernetes.io/worker: "" }
      containers: [{ name: pause, image: registry.k8s.io/pause:3.10, resources: { requests: { cpu: 10m, memory: 40Mi } } }]
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: sim-ebs-csi-controller, namespace: kube-system, labels: { capacity-sim: "true" } }
spec:
  replicas: 2
  selector: { matchLabels: { app: sim-ebs-csi-controller } }
  template:
    metadata: { labels: { app: sim-ebs-csi-controller } }
    spec:
      priorityClassName: system-cluster-critical
      containers: [{ name: pause, image: registry.k8s.io/pause:3.10, resources: { requests: { cpu: 50m, memory: 120Mi } } }]
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: sim-coredns, namespace: kube-system, labels: { capacity-sim: "true" } }
spec:
  replicas: 2
  selector: { matchLabels: { app: sim-coredns } }
  template:
    metadata: { labels: { app: sim-coredns } }
    spec:
      priorityClassName: system-cluster-critical
      containers: [{ name: pause, image: registry.k8s.io/pause:3.10, resources: { requests: { cpu: 100m, memory: 70Mi } } }]
---
# ---- P8 monitoring stack (kube-prometheus-stack, Alertmanager disabled), default priority 0
apiVersion: v1
kind: Namespace
metadata: { name: capacity-sim, labels: { capacity-sim: "true" } }
YAML
  for spec in "prometheus 200m 512Mi" "grafana 50m 128Mi" "prometheus-operator 50m 64Mi" "kube-state-metrics 20m 64Mi"; do
    read -r name cpu mem <<<"$spec"
    cat <<YAML
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: sim-$name, namespace: $SIM_NS }
spec:
  replicas: 1
  selector: { matchLabels: { app: sim-$name } }
  template:
    metadata: { labels: { app: sim-$name } }
    spec:
      containers: [{ name: pause, image: registry.k8s.io/pause:3.10, resources: { requests: { cpu: $cpu, memory: $mem } } }]
YAML
  done
  cat <<YAML
---
apiVersion: apps/v1
kind: DaemonSet
metadata: { name: sim-node-exporter, namespace: $SIM_NS }
spec:
  selector: { matchLabels: { app: sim-node-exporter } }
  template:
    metadata: { labels: { app: sim-node-exporter } }
    spec:
      nodeSelector: { node-role.kubernetes.io/worker: "" }
      containers: [{ name: pause, image: registry.k8s.io/pause:3.10, resources: { requests: { cpu: 20m, memory: 32Mi } } }]
YAML
}

label_workers() {
  for node in $(kubectl get nodes -l '!node-role.kubernetes.io/control-plane' -o name); do
    kubectl label "$node" node-role.kubernetes.io/worker= --overwrite >/dev/null
  done
}

case "${1:-report}" in
  report) report ;;
  peak)
    label_workers
    echo "== Peak simulation: AWS system pods + monitoring stack + storefront at 5 replicas + rolling update =="
    simulation | kubectl apply -f - | sed 's/^/   /'
    kc patch hpa storefront --type=merge -p '{"spec":{"minReplicas":5}}' >/dev/null
    echo "   storefront HPA minReplicas=5 (HPA at its maximum)"
    sleep 40
    kc rollout restart deployment/order-service >/dev/null
    echo "   rolling update of order-service started (needs one extra pod slot)"
    sleep 45
    report
    ;;
  cleanup)
    simulation | kubectl delete --ignore-not-found -f - >/dev/null 2>&1 || true
    kc patch hpa storefront --type=merge -p '{"spec":{"minReplicas":2}}' >/dev/null
    echo "   simulation removed, storefront HPA back to 2-5"
    ;;
  max-pods)
    N=${2:?usage: $0 max-pods N}
    for node in $(kind get nodes --name "$CLUSTER_NAME"); do
      docker exec "$node" sh -c "sed -i 's/^maxPods: .*/maxPods: $N/' /var/lib/kubelet/config.yaml && systemctl restart kubelet"
    done
    until [[ "$(kubectl get nodes -o jsonpath='{.items[*].status.allocatable.pods}' | tr ' ' '\n' | sort -u)" == "$N" ]]; do sleep 2; done
    echo "   kubelet pod limit set to $N on every node"
    ;;
  *) echo "usage: $0 report|peak|cleanup|max-pods N" >&2; exit 1 ;;
esac
