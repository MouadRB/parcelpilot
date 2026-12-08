#!/usr/bin/env bash
# Jenkins CI/CD server (Part 7): created by Terraform when TF_VAR_jenkins_enabled=true.
#   ./scripts/jenkins.sh status                 instance, setup progress, URL
#   ./scripts/jenkins.sh password               admin password (from SSM Parameter Store)
#   ./scripts/jenkins.sh deployer [FILE]        create the jenkins-deployer ServiceAccount and write its kubeconfig
#   ./scripts/jenkins.sh setup                  deployer kubeconfig -> SSM (SecureString), read by the pipeline
#   ./scripts/jenkins.sh webhook                create or update the GitHub push webhook (gh CLI, signed with the secret)
#   ./scripts/jenkins.sh logs                   end of the setup log from the instance console
#   ./scripts/jenkins.sh forget                 delete the SSM parameters (run by infra.sh down)
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_REGION=${AWS_REGION:-us-east-1} AWS_PAGER=""
SSM=/parcelpilot/jenkins
NS=retail
REPO=${GITHUB_REPO:-MouadRB/parcelpilot}
ok()   { printf '   \033[32m✔\033[0m %s\n' "$*"; }
info() { printf '   %s\n' "$*"; }
die()  { printf '   \033[31m✘\033[0m %s\n' "$*" >&2; exit 1; }

instance() {
  aws ec2 describe-instances --filters Name=tag:Name,Values=parcelpilot-jenkins Name=instance-state-name,Values=pending,running \
    --query 'Reservations[0].Instances[0].[InstanceId,State.Name]' --output text
}
url() {
  local ip
  ip=$(aws ec2 describe-addresses --filters Name=tag:Name,Values=parcelpilot-jenkins --query 'Addresses[0].PublicIp' --output text)
  [[ "$ip" != None ]] || die "no Jenkins Elastic IP: apply Terraform with TF_VAR_jenkins_enabled=true"
  echo "http://$ip:8080"
}
param() { aws ssm get-parameter --name "$SSM/$1" --with-decryption --query Parameter.Value --output text; }

deployer() { # write a kubeconfig that can only update the Deployments of the retail namespace
  local out=${1:-.kubeconfig-deployer} server ca token
  kubectl apply -f k8s/ci/jenkins-deployer.yaml >/dev/null
  for _ in $(seq 1 20); do
    token=$(kubectl -n "$NS" get secret jenkins-deployer-token -o jsonpath='{.data.token}' 2>/dev/null | base64 -d)
    [[ -n "$token" ]] && break
    sleep 1
  done
  [[ -n "$token" ]] || die "the token controller did not fill jenkins-deployer-token"
  server=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')
  ca=$(kubectl config view --minify --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')
  (umask 077; cat >"$out" <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: parcelpilot
    cluster: { server: "$server", certificate-authority-data: "$ca" }
users:
  - name: jenkins-deployer
    user: { token: "$token" }
contexts:
  - name: jenkins-deployer
    context: { cluster: parcelpilot, user: jenkins-deployer, namespace: $NS }
current-context: jenkins-deployer
EOF
  )
  # prove the restriction: allowed to patch deployments in retail, nothing else
  [[ $(KUBECONFIG=$out kubectl auth can-i patch deployments -n "$NS") == yes ]] || die "deployer cannot patch deployments"
  [[ $(KUBECONFIG=$out kubectl auth can-i get secrets -n "$NS" 2>/dev/null || true) == no ]] || die "deployer can read secrets"
  [[ $(KUBECONFIG=$out kubectl auth can-i patch deployments -n kube-system 2>/dev/null || true) == no ]] || die "deployer reaches kube-system"
  ok "jenkins-deployer kubeconfig in $out (patch deployments in $NS: yes; secrets: no; other namespaces: no)"
}

case "${1:-status}" in
  status)
    read -r id state < <(instance)
    [[ "$id" != None ]] || die "no Jenkins instance running"
    ok "instance $id $state, $(url)"
    if aws ec2 get-console-output --instance-id "$id" --latest --output text 2>/dev/null | grep -q JENKINS-READY; then
      ok "setup finished; webhook URL: $(url)/github-webhook/"
    else
      info "setup still running (about 5 minutes after boot): ./scripts/jenkins.sh logs"
    fi ;;
  password) param admin-password ;;
  deployer) deployer "${2:-.kubeconfig-deployer}" ;;
  setup)
    tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
    deployer "$tmp"
    aws ssm put-parameter --name "$SSM/kubeconfig" --type SecureString --tier Intelligent-Tiering --overwrite \
      --value "file://$tmp" >/dev/null
    ok "kubeconfig stored in SSM $SSM/kubeconfig (SecureString), read by scripts/ci/deploy.sh" ;;
  webhook)
    hook_url="$(url)/github-webhook/"
    secret=$(param webhook-secret)
    id=$(gh api "repos/$REPO/hooks" --jq '.[] | select(.config.url | test("/github-webhook/$")) | .id' | head -1)
    body=$(jq -n --arg url "$hook_url" --arg secret "$secret" \
      '{active: true, events: ["push"], config: {url: $url, content_type: "json", secret: $secret, insecure_ssl: "0"}}')
    if [[ -n "$id" ]]; then
      gh api -X PATCH "repos/$REPO/hooks/$id" --input - <<<"$body" >/dev/null; ok "webhook $id updated -> $hook_url"
    else
      id=$(gh api -X POST "repos/$REPO/hooks" --input - <<<"$body" --jq .id); ok "webhook $id created -> $hook_url"
    fi
    info "last delivery: $(gh api "repos/$REPO/hooks/$id/deliveries?per_page=1" --jq '.[0] | "\(.event) \(.status_code) \(.delivered_at)"' 2>/dev/null || echo none)" ;;
  logs)
    read -r id _ < <(instance)
    aws ec2 get-console-output --instance-id "$id" --latest --output text | grep 'jenkins-setup' | tail -${2:-30} ;;
  forget)
    aws ssm delete-parameters --names "$SSM/admin-password" "$SSM/webhook-secret" "$SSM/kubeconfig" \
      --query 'DeletedParameters' --output text | tr '\t' ' ' | sed 's/^/   deleted SSM: /' ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
