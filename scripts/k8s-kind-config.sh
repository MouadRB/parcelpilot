#!/usr/bin/env bash
# Prints the kind cluster configuration (k8s/cluster/kind-config.yaml) with kubelet settings that
# make every node look like an Amazon EKS t3.medium worker to the scheduler:
#   pods        NODE_MAX_PODS (default 17 = VPC CNI limit of a t3.medium: 3 ENIs x (6-1) IPs + 2)
#   cpu         1930m allocatable (2 vCPU - 70m EKS kube-reserved)
#   memory      ~3400Mi allocatable (4 GiB - 442Mi kube-reserved - 100Mi eviction threshold)
# The rest of this machine's CPU and memory is declared "system-reserved" so it cannot be used.
set -euo pipefail
cd "$(dirname "$0")/.."
NODE_MAX_PODS=${NODE_MAX_PODS:-17}
ALLOC_CPU_M=${ALLOC_CPU_M:-1930}
ALLOC_MEM_MI=${ALLOC_MEM_MI:-3400}
HOST_CPU_M=$(( $(nproc) * 1000 ))
HOST_MEM_MI=$(( $(awk '/^MemTotal/ {print $2}' /proc/meminfo) / 1024 ))
RESERVED_CPU_M=$(( HOST_CPU_M - ALLOC_CPU_M ))
RESERVED_MEM_MI=$(( HOST_MEM_MI - ALLOC_MEM_MI - 100 ))   # kubelet also keeps 100Mi for evictions
(( RESERVED_CPU_M > 0 && RESERVED_MEM_MI > 0 )) || { echo "this machine is smaller than a t3.medium node" >&2; exit 1; }

cat k8s/cluster/kind-config.yaml
cat <<YAML
kubeadmConfigPatches:
  - |
    kind: KubeletConfiguration
    maxPods: ${NODE_MAX_PODS}
    systemReserved:
      cpu: "${RESERVED_CPU_M}m"
      memory: "${RESERVED_MEM_MI}Mi"
YAML
