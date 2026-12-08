#!/usr/bin/env bash
# End-of-session FinOps cleanup (Part 10, the PDF's cleanup.sh), then a CLI check that nothing billable is left.
#   ./scripts/cleanup.sh
# 1. infra.sh down: LoadBalancer Services first (the NLB is not a Terraform resource), then the namespaces with
#    their volume claims (the gp3 EBS volumes go with them), then terraform destroy, then the run-time secrets in SSM
# 2. aws-leftovers.sh: EKS, EC2, EBS, load balancers, Elastic IPs, NAT, VPC, ECR, tables, Lambda, alarms, SNS, logs
# Exit code 0 only when the account is clean. "End Lab" alone would NOT stop EKS or the load balancer.
set -uo pipefail
cd "$(dirname "$0")/.."
./scripts/infra.sh down || { echo "infra.sh down failed: rerun ./scripts/cleanup.sh (it is idempotent)"; exit 1; }
echo
if ./scripts/aws-leftovers.sh; then
  printf '\033[32mALL CLEAR: nothing billable left, you can end the lab\033[0m\n'
else
  printf '\033[31mresources left: see above, then rerun ./scripts/cleanup.sh\033[0m\n'
  exit 1
fi
