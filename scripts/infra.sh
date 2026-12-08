#!/usr/bin/env bash
# Terraform pipeline for the AWS infrastructure (Part 5), run with the Learner Lab credentials.
#
#   ./scripts/infra.sh plan    stages 1-5: checks, remote state, init, quality gate, saved plan
#   ./scripts/infra.sh up      stages 1-8: ... + apply the saved plan, kubeconfig, verification
#   ./scripts/infra.sh verify  stage 8 only
#   ./scripts/infra.sh down    delete what Kubernetes created in AWS (load balancers, volumes),
#                              then terraform destroy (the state bucket and lock table are kept)
#
# Environment: ALLOW_DESTROY=1 lets `up` apply a plan that deletes or replaces resources.
set -euo pipefail
cd "$(dirname "$0")/.."
TF_DIR=terraform
PLAN_FILE=tfplan
REGION=${AWS_REGION:-us-east-1}
export AWS_REGION=$REGION TF_IN_AUTOMATION=1 TF_INPUT=0

bold() { printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
ok() { printf '   \033[32m✔\033[0m %s\n' "$*"; }
fail() { printf '   \033[31m✘ %s\033[0m\n' "$*" >&2; exit 1; }
tf() { terraform -chdir="$TF_DIR" "$@"; }

stage_preflight() {
  bold "1. Preflight: tools, Learner Lab credentials, LabRole, secrets"
  for tool in terraform aws kubectl jq; do command -v "$tool" >/dev/null || fail "$tool is not installed (mise install)"; done
  ok "tools: $(terraform version -json | jq -r .terraform_version) / $(aws --version 2>&1 | cut -d' ' -f1)"
  IDENTITY=$(aws sts get-caller-identity --output json 2>/dev/null) ||
    fail "no valid AWS credentials: start the lab, copy AWS Details > AWS CLI into ~/.aws/credentials"
  ACCOUNT_ID=$(jq -r .Account <<<"$IDENTITY")
  ok "identity $(jq -r .Arn <<<"$IDENTITY" | sed 's#.*:assumed-role/##; s#/.*##') in account $ACCOUNT_ID, region $REGION"
  aws iam get-role --role-name LabRole --query Role.Arn --output text >/dev/null || fail "LabRole not found"
  ok "LabRole exists (control plane, nodes and pods run as LabRole)"
  ./scripts/check-secrets.sh >/dev/null || fail "secret scan failed: run ./scripts/check-secrets.sh"
  ok "no AWS keys or state files tracked by Git"
  STATE_BUCKET="parcelpilot-tfstate-$ACCOUNT_ID"
}

stage_remote_state() {
  bold "2. Remote state: S3 bucket + DynamoDB lock table (scripts/bootstrap-state.sh)"
  ./scripts/bootstrap-state.sh
}

stage_init() {
  bold "3. Init: providers (versions from .terraform.lock.hcl) and S3 backend"
  tf init -reconfigure -backend-config="bucket=$STATE_BUCKET" -backend-config="region=$REGION" >/dev/null
  ok "backend s3://$STATE_BUCKET/parcelpilot/infra.tfstate, locked by parcelpilot-tf-locks"
}

stage_quality() {
  bold "4. Quality gate: format, validation, offline tests"
  tf fmt -check -recursive >/dev/null || fail "terraform fmt -recursive needed"
  ok "formatting"
  tf validate >/dev/null && ok "validation"
  # hermetic: the operator's TF_VAR_* (e.g. TF_VAR_jenkins_enabled=true) must not change the offline tests
  env $(compgen -e | grep '^TF_VAR_' | sed 's/^/-u /') terraform -chdir="$TF_DIR" test >/dev/null ||
    fail "terraform test failed (run it in $TF_DIR to see why)"
  ok "offline plan tests (mocked AWS provider)"
}

stage_plan() {
  bold "5. Plan: compute the changes and save them"
  set +e
  tf plan -out="$PLAN_FILE" -detailed-exitcode -lock-timeout=60s >"$TF_DIR/plan.log" 2>&1
  local code=$?
  set -e
  ((code == 1)) && { tail -30 "$TF_DIR/plan.log"; fail "plan failed"; }
  local summary
  summary=$(tf show -json "$PLAN_FILE" | jq -r '
    [.resource_changes[].change.actions | join("/")] | group_by(.) | map("\(length) \(.[0])") | join(", ")')
  ok "saved to $TF_DIR/$PLAN_FILE: ${summary:-no changes}"
  DESTRUCTIVE=$(tf show -json "$PLAN_FILE" | jq -r '.resource_changes[] | select(.change.actions | index("delete")) | .address')
  if [[ -n "$DESTRUCTIVE" ]]; then
    printf '   \033[33m! deletes or replaces:\033[0m\n'; sed 's/^/     - /' <<<"$DESTRUCTIVE"
  fi
  PLAN_HAS_CHANGES=$((code == 2))
}

stage_apply() {
  bold "6. Apply the saved plan"
  if ((PLAN_HAS_CHANGES == 0)); then ok "nothing to change"; return; fi
  if [[ -n "$DESTRUCTIVE" && "${ALLOW_DESTROY:-0}" != 1 ]]; then
    fail "the plan deletes resources: review it, then rerun with ALLOW_DESTROY=1"
  fi
  tf apply -lock-timeout=60s "$PLAN_FILE"
  rm -f "$TF_DIR/$PLAN_FILE"
  ok "applied"
}

stage_kubeconfig() {
  bold "7. kubeconfig"
  CLUSTER=$(tf output -raw cluster_name)
  aws eks update-kubeconfig --region "$REGION" --name "$CLUSTER" --alias "$CLUSTER" >/dev/null
  ok "kubectl context $CLUSTER"
}

stage_verify() {
  bold "8. Verification"
  CLUSTER=${CLUSTER:-$(tf output -raw cluster_name)}
  local status version
  read -r status version < <(aws eks describe-cluster --name "$CLUSTER" --query 'cluster.[status,version]' --output text)
  [[ "$status" == ACTIVE ]] || fail "cluster $CLUSTER is $status"
  ok "cluster $CLUSTER ACTIVE, Kubernetes $version"
  for addon in $(aws eks list-addons --cluster-name "$CLUSTER" --query 'addons[]' --output text); do
    status=$(aws eks describe-addon --cluster-name "$CLUSTER" --addon-name "$addon" --query addon.status --output text)
    [[ "$status" == ACTIVE ]] || fail "add-on $addon is $status"
  done
  ok "add-ons ACTIVE: $(aws eks list-addons --cluster-name "$CLUSTER" --query 'addons[]' --output text | tr '\t' ' ')"
  kubectl wait --for=condition=Ready nodes --all --timeout=300s >/dev/null
  local nodes pods
  nodes=$(kubectl get nodes --no-headers | wc -l)
  pods=$(kubectl get nodes -o jsonpath='{.items[*].status.allocatable.pods}' | tr ' ' '\n' | sort -u | paste -sd,)
  ok "$nodes nodes Ready, allocatable pods per node: $pods"
  [[ "$pods" == 110 ]] || printf '   \033[33m! expected 110 pods per node (prefix delegation); fallback: node_scaling.desired = 3\033[0m\n'
  kubectl -n kube-system rollout status daemonset/aws-node --timeout=180s >/dev/null
  kubectl -n kube-system rollout status deployment/ebs-csi-controller --timeout=180s >/dev/null
  ok "aws-node (VPC CNI) and EBS CSI driver running"
  for table in $(tf output -raw carts_table) $(tf output -raw incidents_table); do
    [[ "$(aws dynamodb describe-table --table-name "$table" --query Table.TableStatus --output text)" == ACTIVE ]] || fail "$table not ACTIVE"
  done
  ok "DynamoDB tables ACTIVE: $(tf output -raw carts_table), $(tf output -raw incidents_table)"
  ok "ECR repositories: $(aws ecr describe-repositories --query 'length(repositories[?starts_with(repositoryName, `parcelpilot/`)])')"
  local fn
  fn=$(tf output -raw incident_recorder_function)
  [[ "$(aws lambda get-function --function-name "$fn" --query Configuration.State --output text)" == Active ]] || fail "Lambda $fn not Active"
  [[ "$(aws sns list-subscriptions-by-topic --topic-arn "$(tf output -raw alarm_topic_arn)" \
    --query 'length(Subscriptions[?Protocol==`lambda`])')" == 1 ]] || fail "SNS topic not subscribed by $fn"
  aws s3api head-bucket --bucket "$(tf output -raw incidents_bucket)" >/dev/null 2>&1 || fail "bucket $(tf output -raw incidents_bucket) missing (scripts/bootstrap-state.sh)"
  ok "alarm $(tf output -raw node_cpu_alarm) -> SNS -> Lambda $fn (Active) -> $(tf output -raw incidents_table) + s3://$(tf output -raw incidents_bucket)"
  local jenkins
  jenkins=$(tf output -raw jenkins_url 2>/dev/null || true)
  if [[ -n "$jenkins" && "$jenkins" != null ]]; then
    ok "Jenkins $jenkins (setup takes about 5 minutes after boot: ./scripts/jenkins.sh status)"
  fi
}

stage_down() {
  bold "Destroy: Kubernetes-created AWS resources first, then terraform destroy"
  CLUSTER=eks-parcelpilot
  if aws eks describe-cluster --name "$CLUSTER" >/dev/null 2>&1; then
    aws eks update-kubeconfig --region "$REGION" --name "$CLUSTER" --alias "$CLUSTER" >/dev/null
    # load balancers and EBS volumes are created by Kubernetes, not Terraform: left behind they keep
    # billing and their network interfaces block the VPC deletion
    kubectl get svc -A -o json | jq -r '.items[] | select(.spec.type == "LoadBalancer") | "\(.metadata.namespace) \(.metadata.name)"' |
      while read -r ns name; do kubectl -n "$ns" delete svc "$name" --wait=true; done
    # deleting the namespaces removes the pods first, then their volume claims (a claim in use by a
    # pod cannot be deleted); the gp3 StorageClass has reclaimPolicy Delete, so the EBS volumes go too
    kubectl delete namespace retail monitoring load-test --ignore-not-found --wait=true --timeout=600s
    ok "LoadBalancer Services, application namespaces and their EBS volumes deleted"
  fi
  tf destroy -auto-approve -lock-timeout=60s
  # secrets written at run time by the Jenkins server and scripts/jenkins.sh (not Terraform resources)
  ./scripts/jenkins.sh forget 2>/dev/null || true
  ok "infrastructure destroyed (state bucket and lock table kept)"
}

case "${1:-}" in
  plan) stage_preflight; stage_remote_state; stage_init; stage_quality; stage_plan ;;
  up) stage_preflight; stage_remote_state; stage_init; stage_quality; stage_plan; stage_apply; stage_kubeconfig; stage_verify ;;
  verify) stage_preflight; stage_init; stage_verify ;;
  down) stage_preflight; stage_init; stage_down ;;
  *) echo "usage: $0 plan|up|verify|down" >&2; exit 1 ;;
esac
