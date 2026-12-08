#!/usr/bin/env bash
# Lists what is left in the AWS account after a cleanup (read-only). Exit code 1 if anything billable
# remains. The Terraform state bucket, the lock table and the budget are kept on purpose.
#   ./scripts/aws-leftovers.sh
set -uo pipefail
export AWS_REGION=${AWS_REGION:-us-east-1} AWS_PAGER=""
LEFT=0
row() { # row LABEL VALUE : VALUE empty or "0" = clean
  if [[ -z "$2" || "$2" == 0 || "$2" == None ]]; then printf '   \033[32m✔\033[0m %-32s none\n' "$1"
  else printf '   \033[31m✘\033[0m %-32s %s\n' "$1" "$(tr '\t\n' '  ' <<<"$2")"; LEFT=1; fi
}
printf '\033[1m== Billable resources in %s ==\033[0m\n' "$AWS_REGION"
row "EKS clusters" "$(aws eks list-clusters --query 'clusters[]' --output text)"
row "EC2 instances (not terminated)" "$(aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].[InstanceId,InstanceType,State.Name]' --output text)"
row "EBS volumes" "$(aws ec2 describe-volumes --query 'Volumes[].[VolumeId,Size,State]' --output text)"
row "Load balancers (ALB/NLB)" "$(aws elbv2 describe-load-balancers --query 'LoadBalancers[].LoadBalancerName' --output text)"
row "Classic load balancers" "$(aws elb describe-load-balancers --query 'LoadBalancerDescriptions[].LoadBalancerName' --output text)"
row "Elastic IPs" "$(aws ec2 describe-addresses --query 'Addresses[].PublicIp' --output text)"
row "NAT gateways" "$(aws ec2 describe-nat-gateways --filter Name=state,Values=pending,available --query 'NatGateways[].NatGatewayId' --output text)"
row "VPCs tagged Project=parcelpilot" "$(aws ec2 describe-vpcs --filters Name=tag:Project,Values=parcelpilot --query 'Vpcs[].VpcId' --output text)"
row "ECR repositories parcelpilot/*" "$(aws ecr describe-repositories --query 'repositories[?starts_with(repositoryName, `parcelpilot/`)].repositoryName' --output text)"
row "DynamoDB tables (app)" "$(aws dynamodb list-tables --query 'TableNames[?starts_with(@, `parcelpilot-`) && @ != `parcelpilot-tf-locks`]' --output text)"
row "Lambda functions parcelpilot*" "$(aws lambda list-functions --query 'Functions[?starts_with(FunctionName, `parcelpilot`)].FunctionName' --output text)"
row "SSM parameters /parcelpilot/*" "$(aws ssm describe-parameters --parameter-filters Key=Name,Option=BeginsWith,Values=/parcelpilot/ --query 'Parameters[].Name' --output text)"
row "SNS topics parcelpilot*" "$(aws sns list-topics --query 'Topics[?contains(TopicArn, `:parcelpilot`)].TopicArn' --output text)"
row "Log groups /aws/lambda/parcelpilot*" "$(aws logs describe-log-groups --log-group-name-prefix /aws/lambda/parcelpilot --query 'logGroups[].logGroupName' --output text)"
row "CloudWatch alarms parcelpilot*" "$(aws cloudwatch describe-alarms --alarm-name-prefix parcelpilot --query 'MetricAlarms[].AlarmName' --output text)"
printf '\033[1m== Kept on purpose ==\033[0m\n'
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
aws s3api head-bucket --bucket "parcelpilot-tfstate-$ACCOUNT_ID" >/dev/null 2>&1 && echo "   S3 parcelpilot-tfstate-$ACCOUNT_ID (Terraform state, a few KB)"
aws s3api head-bucket --bucket "parcelpilot-incidents-$ACCOUNT_ID" >/dev/null 2>&1 &&
  echo "   S3 parcelpilot-incidents-$ACCOUNT_ID (incident archive, $(aws s3 ls "s3://parcelpilot-incidents-$ACCOUNT_ID" --recursive | wc -l) reports)"
aws dynamodb describe-table --table-name parcelpilot-tf-locks >/dev/null 2>&1 && echo "   DynamoDB parcelpilot-tf-locks (on-demand: no cost while idle)"
aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name parcelpilot-monthly \
  --query 'Budget.[BudgetLimit.Amount,CalculatedSpend.ActualSpend.Amount]' --output text 2>/dev/null |
  awk '{printf "   Budget parcelpilot-monthly: %s USD spent of %s USD this month\n", $2, $1}'
exit $LEFT
