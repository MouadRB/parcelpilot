#!/usr/bin/env bash
# Lists what is left in the AWS account after a cleanup (read-only). Exit code 1 if anything billable
# remains OR could not be checked: a stopped lab denies every call, which is never reported as clean.
# The Terraform state bucket, the lock table, the incident archive and the budget are kept on purpose.
#   ./scripts/aws-leftovers.sh
set -uo pipefail
export AWS_REGION=${AWS_REGION:-us-east-1} AWS_PAGER=""
LEFT=0
row() { # row LABEL aws-cli-args... : output empty or "None" = clean; a failed call = unknown
  local label=$1 out
  shift
  if ! out=$(aws "$@" 2>/dev/null); then # errors hidden: they contain the lab user's e-mail
    printf '   \033[31m?\033[0m %-36s could not check (access denied or lab stopped)\n' "$label"; LEFT=1; return
  fi
  if [[ -z "$out" || "$out" == None ]]; then printf '   \033[32m✔\033[0m %-36s none\n' "$label"
  else printf '   \033[31m✘\033[0m %-36s %s\n' "$label" "$(tr '\t\n' '  ' <<<"$out")"; LEFT=1; fi
}

printf '\033[1m== Billable resources in %s ==\033[0m\n' "$AWS_REGION"
if ! ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text 2>/dev/null); then
  printf '   \033[31m?\033[0m AWS credentials invalid or expired: nothing could be checked\n'; exit 1
fi
row "EKS clusters" eks list-clusters --query 'clusters[]' --output text
row "EC2 instances (not terminated)" ec2 describe-instances \
  --filters Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].[InstanceId,InstanceType,State.Name]' --output text
row "EBS volumes" ec2 describe-volumes --query 'Volumes[].[VolumeId,Size,State]' --output text
row "Load balancers (ALB/NLB)" elbv2 describe-load-balancers --query 'LoadBalancers[].LoadBalancerName' --output text
row "Classic load balancers" elb describe-load-balancers --query 'LoadBalancerDescriptions[].LoadBalancerName' --output text
row "Elastic IPs" ec2 describe-addresses --query 'Addresses[].PublicIp' --output text
row "NAT gateways" ec2 describe-nat-gateways --filter Name=state,Values=pending,available \
  --query 'NatGateways[].NatGatewayId' --output text
row "VPCs tagged Project=parcelpilot" ec2 describe-vpcs --filters Name=tag:Project,Values=parcelpilot \
  --query 'Vpcs[].VpcId' --output text
row "ECR repositories parcelpilot/*" ecr describe-repositories \
  --query 'repositories[?starts_with(repositoryName, `parcelpilot/`)].repositoryName' --output text
row "DynamoDB tables (app)" dynamodb list-tables \
  --query 'TableNames[?starts_with(@, `parcelpilot-`) && @ != `parcelpilot-tf-locks`]' --output text
row "Lambda functions parcelpilot*" lambda list-functions \
  --query 'Functions[?starts_with(FunctionName, `parcelpilot`)].FunctionName' --output text
row "SSM parameters /parcelpilot/*" ssm describe-parameters \
  --parameter-filters Key=Name,Option=BeginsWith,Values=/parcelpilot/ --query 'Parameters[].Name' --output text
row "SNS topics parcelpilot*" sns list-topics --query 'Topics[?contains(TopicArn, `:parcelpilot`)].TopicArn' --output text
row "Log groups /aws/lambda/parcelpilot*" logs describe-log-groups --log-group-name-prefix /aws/lambda/parcelpilot \
  --query 'logGroups[].logGroupName' --output text
row "CloudWatch alarms parcelpilot*" cloudwatch describe-alarms --alarm-name-prefix parcelpilot \
  --query 'MetricAlarms[].AlarmName' --output text

printf '\033[1m== Kept on purpose ==\033[0m\n'
aws s3api head-bucket --bucket "parcelpilot-tfstate-$ACCOUNT_ID" >/dev/null 2>&1 &&
  echo "   S3 parcelpilot-tfstate-$ACCOUNT_ID (Terraform state, a few KB)"
aws s3api head-bucket --bucket "parcelpilot-incidents-$ACCOUNT_ID" >/dev/null 2>&1 &&
  echo "   S3 parcelpilot-incidents-$ACCOUNT_ID (incident archive, $(aws s3 ls "s3://parcelpilot-incidents-$ACCOUNT_ID" --recursive 2>/dev/null | wc -l) reports)"
aws dynamodb describe-table --table-name parcelpilot-tf-locks >/dev/null 2>&1 &&
  echo "   DynamoDB parcelpilot-tf-locks (on-demand: no cost while idle)"
aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name parcelpilot-monthly \
  --query 'Budget.[BudgetLimit.Amount,CalculatedSpend.ActualSpend.Amount]' --output text 2>/dev/null |
  awk '{printf "   Budget parcelpilot-monthly: %s USD spent of %s USD this month\n", $2, $1}'
exit $LEFT
