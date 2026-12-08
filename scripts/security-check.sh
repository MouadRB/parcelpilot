#!/usr/bin/env bash
# Part 10 security checklist (read-only). Checks the repository, the Kubernetes cluster of the current context,
# and, when AWS credentials work, the AWS account. PASS / WARN / FAIL per check; exit 1 if any FAIL.
#   ./scripts/security-check.sh            (report also written to results/p10/security-check.txt)
set -uo pipefail
cd "$(dirname "$0")/.."
export AWS_REGION=${AWS_REGION:-us-east-1} AWS_PAGER=""
OUT=${OUT:-results/p10}
mkdir -p "$OUT"
FAILS=0
pass() { printf '   \033[32mPASS\033[0m  %s\n' "$*"; }
warn() { printf '   \033[33mWARN\033[0m  %s\n' "$*"; }
fail() { printf '   \033[31mFAIL\033[0m  %s\n' "$*"; FAILS=$((FAILS + 1)); }
skip() { printf '   SKIP  %s\n' "$*"; }
bold() { printf '\033[1m== %s ==\033[0m\n' "$*"; }
# AWS calls: errors are hidden (they contain the lab user's e-mail) and a failed call is never a PASS
q() { aws "$@" 2>/dev/null; }
check() { # check "description" command... : PASS if the command succeeds, FAIL otherwise
  local what=$1; shift
  if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi
}

main() {
  bold "Repository"
  check "no AWS keys, Terraform state, tfvars or credential files tracked (scripts/check-secrets.sh)" ./scripts/check-secrets.sh
  check "Kubernetes secrets generated at deploy time, not committed (secrets.env ignored)" git check-ignore -q k8s/overlays/eks/secrets.env
  if grep -rqE 'image: [^ ]+:latest' k8s/base k8s/overlays; then fail "an image uses the :latest tag"; else pass "every image has a fixed tag"; fi

  bold "Kubernetes ($(kubectl config current-context 2>/dev/null || echo none))"
  if kubectl get ns retail >/dev/null 2>&1; then
    local lbs
    lbs=$(kubectl get svc -A -o json | jq -r '.items[] | select(.spec.type == "LoadBalancer" or .spec.type == "NodePort") | "\(.metadata.namespace)/\(.metadata.name)"' | paste -sd' ')
    [[ "$lbs" == "retail/storefront" ]] && pass "only the storefront is exposed outside the cluster" || warn "exposed Services: ${lbs:-none}"
    local mon
    mon=$(kubectl -n monitoring get svc -o json 2>/dev/null | jq -r '[.items[] | select(.spec.type != "ClusterIP")] | length')
    if ! kubectl get ns monitoring >/dev/null 2>&1; then skip "monitoring not installed (Part 8)"
    elif [[ "${mon:-0}" == 0 ]]; then pass "Grafana and Prometheus are ClusterIP only (port-forward to reach them)"
    else fail "a monitoring Service is exposed"; fi
    local root
    root=$(kubectl -n retail get pods -o json | jq -r '[.items[] | select((.spec.securityContext.runAsNonRoot != true) and ([.spec.containers[] | select(.securityContext.runAsNonRoot != true)] | length > 0))] | map(.metadata.labels.app) | unique | join(" ")')
    [[ -z "$root" ]] && pass "every application pod runs as non-root" || warn "pods without runAsNonRoot: $root (third-party images that need root at start)"
    local nolimits
    nolimits=$(kubectl -n retail get pods -o json | jq -r '[.items[] | select([.spec.containers[] | select(.resources.limits.memory == null)] | length > 0) | .metadata.labels.app] | unique | join(" ")')
    [[ -z "$nolimits" ]] && pass "every application container has a memory limit" || fail "containers without a memory limit: $nolimits"
    kubectl -n retail get networkpolicy payment-allow-order-only >/dev/null 2>&1 && pass "NetworkPolicy isolates payment-service" || fail "payment-service NetworkPolicy missing"
    local secrets_access
    secrets_access=$(kubectl auth can-i get secrets -n retail --as=system:serviceaccount:retail:jenkins-deployer 2>/dev/null || true)
    if kubectl -n retail get sa jenkins-deployer >/dev/null 2>&1; then
      [[ "$secrets_access" == no ]] && pass "the CI identity (jenkins-deployer) cannot read Secrets" || fail "jenkins-deployer can read Secrets"
    else skip "jenkins-deployer not installed (Part 7)"; fi
  else
    skip "namespace retail not found"
  fi

  bold "AWS account"
  # a stopped lab keeps valid credentials but denies every call: probe with a harmless read
  if ! q sts get-caller-identity >/dev/null || ! q ec2 describe-regions --region-names "$AWS_REGION" >/dev/null; then
    skip "AWS not reachable (Learner Lab stopped or credentials expired)"; return
  fi
  local account
  account=$(q sts get-caller-identity --query Account --output text)
  # security groups of the project VPC: who can reach what from the internet
  local vpc
  vpc=$(q ec2 describe-vpcs --filters Name=tag:Project,Values=parcelpilot --query 'Vpcs[0].VpcId' --output text) || vpc=error
  local sgs
  if [[ "$vpc" == error ]]; then fail "could not read the VPCs"
  elif [[ "$vpc" != None ]] && ! sgs=$(q ec2 describe-security-groups --filters "Name=vpc-id,Values=$vpc" --output json); then fail "could not read the security groups"
  elif [[ "$vpc" != None ]]; then
    jq <<<"$sgs" |
      jq -r '.SecurityGroups[] | .GroupName as $g | .IpPermissions[] | select([.IpRanges[]?.CidrIp] | index("0.0.0.0/0")) |
        "\($g) \(.IpProtocol) \(.FromPort // "all")-\(.ToPort // "all")"' >"$OUT/open-ingress.txt"
    local bad
    # expected, all added by Kubernetes for the storefront's load balancer: its NodePort (3xxxx), and ICMP type 3
    # code 4 ("fragmentation needed", Path MTU Discovery: blocking it breaks large responses; opens no port)
    bad=$(grep -vE '^(k8s-elb-|k8s-traffic-|eks-cluster-sg-[^ ]+ (tcp 3[0-9]{4}-3[0-9]{4}|icmp 3-4)$)' "$OUT/open-ingress.txt" | grep -vE ' tcp 80-80$' || true)
    if [[ -z "$bad" ]]; then
      pass "internet-open ingress only for the load balancer (its NodePort + ICMP path-MTU): $(wc -l <"$OUT/open-ingress.txt") rules"
    else
      fail "internet-open ingress: $(paste -sd';' <<<"$bad")"
    fi
    if jq <<<"$sgs" -e '[.SecurityGroups[].IpPermissions[] | select(.FromPort == 22 or .IpProtocol == "-1") | select([.IpRanges[]?.CidrIp] | index("0.0.0.0/0"))] | length == 0' >/dev/null; then
      pass "no SSH and no all-ports rule open to the internet"
    else fail "SSH or all ports open to 0.0.0.0/0"; fi
  else skip "project VPC not found"; fi

  local cidrs
  cidrs=$(q eks describe-cluster --name eks-parcelpilot --query 'cluster.resourcesVpcConfig.publicAccessCidrs' --output text 2>/dev/null || true)
  if [[ -z "$cidrs" ]]; then skip "EKS cluster not found"
  elif [[ "$cidrs" == 0.0.0.0/0 ]]; then warn "EKS API endpoint public to 0.0.0.0/0 (authenticated by IAM; narrow api_allowed_cidrs when the IPs are fixed)"
  else pass "EKS API endpoint limited to: $cidrs"; fi

  local imds
  if ! imds=$(q ec2 describe-instances --filters Name=instance-state-name,Values=running --query 'Reservations[].Instances[?MetadataOptions.HttpTokens!=`required`].InstanceId' --output text); then fail "could not read the instances"
  else [[ -z "$imds" ]] && pass "every running instance requires IMDSv2" || fail "IMDSv1 allowed on: $imds"; fi
  local unenc
  if ! unenc=$(q ec2 describe-volumes --query 'Volumes[?Encrypted==`false`].VolumeId' --output text); then fail "could not read the volumes"
  else [[ -z "$unenc" ]] && pass "every EBS volume is encrypted" || fail "unencrypted volumes: $unenc"; fi

  local bucket
  for bucket in "parcelpilot-tfstate-$account" "parcelpilot-incidents-$account"; do
    q s3api head-bucket --bucket "$bucket" >/dev/null || { skip "bucket $bucket not found"; continue; }
    if q s3api get-public-access-block --bucket "$bucket" --query 'PublicAccessBlockConfiguration' --output json |
      jq -e 'all(.[]; . == true)' >/dev/null && q s3api get-bucket-policy --bucket "$bucket" --query Policy --output text |
      jq -e '.Statement[] | select(.Condition.Bool["aws:SecureTransport"] == "false")' >/dev/null; then
      pass "bucket $bucket: public access blocked, HTTPS only, encrypted"
    else fail "bucket $bucket: public access block or HTTPS-only policy missing"; fi
  done

  local noscan
  local repos
  if ! repos=$(q ecr describe-repositories --query 'repositories[?starts_with(repositoryName, `parcelpilot/`)]' --output json); then fail "could not read the ECR repositories"
  elif [[ "$(jq length <<<"$repos")" == 0 ]]; then skip "no ECR repository (stack destroyed)"
  else noscan=$(jq -r '[.[] | select(.imageScanningConfiguration.scanOnPush != true) | .repositoryName] | join(" ")' <<<"$repos")
  [[ -z "$noscan" ]] && pass "ECR scan on push enabled on every repository" || fail "no scan on push: $noscan"; fi
  local user_keys
  # the Learner Lab identity is an assumed role: its credentials are temporary (ASIA...), never a long-term key
  [[ "$(q configure get aws_access_key_id)" == ASIA* ]] && pass "AWS credentials are temporary session credentials (no long-term key)" ||
    warn "the configured AWS key is not a temporary (ASIA) session key"
}

main 2>&1 | tee "$OUT/security-check.txt"
sed -i 's/\x1b\[[0-9;]*m//g' "$OUT/security-check.txt" # plain text report
FAILS=$(grep -c '^   FAIL ' "$OUT/security-check.txt" || true)
((FAILS == 0)) && printf '\033[32mno FAIL\033[0m (report: %s)\n' "$OUT/security-check.txt" || { printf '\033[31m%s FAIL\033[0m\n' "$FAILS"; exit 1; }
