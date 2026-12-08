# CloudWatch vs Prometheus/Grafana in ParcelPilot

ParcelPilot uses both, for different jobs. This comparison is based on what each one did in the project
(Part 8: Prometheus and Grafana on EKS; Part 9: the CloudWatch alarm that records incidents), not on
feature lists.

## What each one watched

| | CloudWatch (Part 9) | Prometheus + Grafana (Part 8) |
|---|---|---|
| **Runs where** | Managed by AWS, outside the cluster | Inside the cluster, namespace `monitoring` (Helm chart kube-prometheus-stack) |
| **Sees** | AWS resources: EC2 CPU of the node group, Lambda, DynamoDB, load balancer | Kubernetes and the application: pods, containers, the 8 services' `/metrics` (HTTP rate, errors, latency, circuit breakers, outbox), nodes |
| **Collection** | AWS pushes metrics; EC2 every 5 min by default, every **1 min** with detailed monitoring (enabled in the launch template) | Prometheus pulls every **30 s** (33 targets UP) |
| **Granularity** | Per instance or Auto Scaling group; no view inside a pod | Per pod, container, service, route, status code |
| **Query and alert language** | Metric + statistic + threshold + periods (`CPUUtilization` average > 75 % for 3 × 60 s) | PromQL, rules in a `PrometheusRule` (joins, rates, `max_over_time`, recording rules) |
| **Alert action** | Direct AWS actions: SNS → Lambda → DynamoDB + S3 (incident recorded) | Shown in Prometheus/Grafana; Alertmanager disabled here to fit the 2-node pod budget |
| **Measured alert delay** | Real CPU load: **about 4.5 min** from the load start to ALARM (3 one-minute points must breach) | `PodCrashLooping`: **84 s** to FIRING, **33 s** to RESOLVED |
| **Retention** | 15 months (by resolution), kept after the cluster is destroyed | 3 days on a 5 GiB gp3 volume, **lost when the cluster is destroyed** (every lab session) |
| **Dashboards** | CloudWatch dashboards (not used) | 5 ParcelPilot dashboards + 24 Kubernetes dashboards, exported as JSON in Git |
| **Cost model** | Pay per use: detailed monitoring, alarms, custom metrics, API calls, log ingestion | No AWS bill of its own, but it uses the cluster: about **360m CPU and 864 MiB** of requests, two EBS volumes (7 GiB) |
| **Operations** | Nothing to install, upgrade or size | Helm release to install, size, upgrade and back up; it fails with the cluster it watches |
| **Lab constraints** | Works with `LabRole`; alarm actions need no extra role | Must fit on 2 × t3.medium nodes (Part 3); needed ServiceMonitors (the operator ignores `prometheus.io` annotations) and a NetworkPolicy exception for payment-service |

## Strengths and limits observed

**CloudWatch**
- Watches from outside: it still works when the cluster is overloaded or gone. That is why the incident chain
  (alarm → SNS → Lambda) uses it: the incident history in DynamoDB and S3 survives the teardown.
- Native AWS actions (SNS, Lambda, Auto Scaling) without running anything.
- Slow and coarse for applications: one-minute points at best, no per-pod or per-request view without
  extra agents (Container Insights, custom metrics), which are billed.

**Prometheus + Grafana**
- Application-level visibility: error rate per route, latency percentiles, circuit-breaker state, replica
  mismatch, crash loops. None of this exists in CloudWatch without extra work.
- Faster: 30 s scrapes, an alert in 84 s instead of about 4.5 min.
- Portable: the same dashboards and rules run on the local kind cluster and on EKS.
- Its cost is capacity inside a small cluster, and its data dies with the cluster unless remote storage
  (Amazon Managed Prometheus, Thanos) is added.

## Conclusion: when to use which

- **CloudWatch for the infrastructure and for actions that must survive the cluster**: node CPU, managed
  services (DynamoDB, Lambda, load balancer), billing, and the incident trail.
- **Prometheus and Grafana for the application and Kubernetes**: what the services do, how fast, and with
  which errors; quick alerts on pods and deployments; dashboards for the team.
- In production the two meet: Grafana can read CloudWatch as a data source, and Prometheus data can be kept in
  Amazon Managed Service for Prometheus so it outlives the cluster. In the Learner Lab, the split above gives
  the most visibility for the least cost.
