#!/usr/bin/env bash
# Whole lab session setup in one command (Part 10): infrastructure, application, monitoring, CI identity.
#   ./scripts/up.sh                       (export TF_VAR_jenkins_enabled=true first to include Jenkins)
# About 25 minutes. Each step is its own script and can be rerun alone if one fails.
set -euo pipefail
cd "$(dirname "$0")/.."
started=$SECONDS
step() { printf '\n\033[1;34m>>> %s\033[0m\n' "$*"; }

step "1/4 infrastructure (Terraform pipeline)";       ./scripts/infra.sh up
step "2/4 application (images to ECR, manifests)";    ./scripts/k8s-deploy.sh eks
step "3/4 monitoring (Prometheus, Grafana, alerts)";  ./scripts/monitoring.sh install
if [[ "${TF_VAR_jenkins_enabled:-false}" == true ]]; then
  step "4/4 CI identity for Jenkins";                 ./scripts/jenkins.sh setup
else
  step "4/4 Jenkins disabled (TF_VAR_jenkins_enabled=true to include it)"
fi

host=$(kubectl -n retail get svc storefront -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
printf '\n\033[1mReady in %d min\033[0m\n' $(((SECONDS - started) / 60))
echo "   Storefront  http://$host"
echo "   Grafana     ./scripts/monitoring.sh grafana  -> http://localhost:3000"
[[ "${TF_VAR_jenkins_enabled:-false}" == true ]] && echo "   Jenkins     $(terraform -chdir=terraform output -raw jenkins_url)  (./scripts/jenkins.sh password)"
echo "   End of session: ./scripts/cleanup.sh"
