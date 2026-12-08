# Monitoring — Prometheus & Grafana on EKS (Part 8)

`kube-prometheus-stack` 93.10.0, Helm release `monitoring`, namespace `monitoring`, installed by
`./scripts/monitoring.sh install` on the cluster of the current kubectl context.

| File | Content |
|---|---|
| `values.yaml` | Chart settings: Prometheus (3 days, gp3 5 GiB), Grafana (gp3 2 GiB, admin secret, sidecar dashboards), Alertmanager and EKS-managed control-plane scrapes disabled, resources sized for 2 × t3.medium |
| `servicemonitors.yaml` | Scrapes `/metrics` of the 8 microservices (Services `tier=backend` in `retail`, port `http`) |
| `prometheusrule.yaml` | `PodCrashLooping` (the tested alert), `DeploymentReplicasMismatch`, the application alerts of the Compose stack, recording rule `service:up` |
| `dashboards/1-5*.json` | The ParcelPilot dashboards (folder ParcelPilot in Grafana), loaded by `kustomization.yaml` as ConfigMaps |
| `dashboards/exported-kubernetes-compute-resources-cluster.json` | A Kubernetes dashboard exported from Grafana |

```bash
./scripts/monitoring.sh status       # pods, volumes, 8 services scraped
./scripts/monitoring.sh test-alert   # crash-looping pod -> PodCrashLooping FIRING -> RESOLVED
./scripts/monitoring.sh grafana      # http://localhost:3000 (prints the admin password)
./scripts/monitoring.sh prometheus   # http://localhost:9090
./scripts/monitoring.sh uninstall    # release, EBS volumes and namespace
```
No Ingress or LoadBalancer: Grafana and Prometheus are only reachable with `kubectl port-forward`.
