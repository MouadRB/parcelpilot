#!/usr/bin/env bash
# Creates the storage that outlives the EKS stack, once per AWS account. Idempotent.
#   S3 bucket  parcelpilot-tfstate-<account>    Terraform state (Part 1): versioned, old versions expire after 30 days
#   DynamoDB   parcelpilot-tf-locks             Terraform lock, key LockID (String), on-demand
#   S3 bucket  parcelpilot-incidents-<account>  incident reports of the Lambda (Part 9), expire after 365 days
#   Budget     parcelpilot-monthly              10 USD per month (Part 1); e-mail alerts if BUDGET_EMAIL is set
# Both buckets: AES-256 encryption, public access blocked, HTTPS-only bucket policy.
# AWS CLI and not Terraform: (1) the backend cannot keep its own state in a bucket that does not exist
# yet, and (2) the Learner Lab organisation policy denies s3:GetBucketObjectLockConfiguration, which
# Terraform's aws_s3_bucket reads after every create, so the Terraform resource always fails there.
set -euo pipefail
REGION=${AWS_REGION:-us-east-1}
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="parcelpilot-tfstate-$ACCOUNT_ID"
TABLE=parcelpilot-tf-locks
INCIDENTS_BUCKET="parcelpilot-incidents-$ACCOUNT_ID"
ok() { printf '   \033[32m✔\033[0m %s\n' "$*"; }

ensure_bucket() { # create if missing, then (re)apply encryption, public access block, HTTPS-only policy, tags
  local bucket=$1 role=$2
  if aws s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
    ok "bucket $bucket exists"
  else
    # us-east-1 is the only region that refuses a LocationConstraint
    if [[ "$REGION" == us-east-1 ]]; then aws s3api create-bucket --bucket "$bucket" >/dev/null
    else aws s3api create-bucket --bucket "$bucket" --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null; fi
    ok "bucket $bucket created"
  fi
  aws s3api put-bucket-encryption --bucket "$bucket" --server-side-encryption-configuration \
    '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
  aws s3api put-public-access-block --bucket "$bucket" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-policy --bucket "$bucket" --policy "$(jq -nc --arg b "$bucket" '{Version: "2012-10-17", Statement: [{
    Sid: "HttpsOnly", Effect: "Deny", Principal: "*", Action: "s3:*",
    Resource: ["arn:aws:s3:::\($b)", "arn:aws:s3:::\($b)/*"], Condition: {Bool: {"aws:SecureTransport": "false"}}}]}')"
  aws s3api put-bucket-tagging --bucket "$bucket" \
    --tagging "TagSet=[{Key=Project,Value=parcelpilot},{Key=ManagedBy,Value=bootstrap-state.sh},{Key=Role,Value=$role}]"
}

ensure_bucket "$BUCKET" terraform-state
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration \
  '{"Rules":[{"ID":"expire-old-state-versions","Status":"Enabled","Filter":{},"NoncurrentVersionExpiration":{"NoncurrentDays":30}}]}' >/dev/null
ok "state bucket: versioning, 30-day expiry of old versions"

if aws dynamodb describe-table --table-name "$TABLE" >/dev/null 2>&1; then
  ok "lock table $TABLE exists"
else
  aws dynamodb create-table --table-name "$TABLE" --billing-mode PAY_PER_REQUEST \
    --attribute-definitions AttributeName=LockID,AttributeType=S --key-schema AttributeName=LockID,KeyType=HASH \
    --tags "Key=Project,Value=parcelpilot" "Key=ManagedBy,Value=bootstrap-state.sh" >/dev/null
  aws dynamodb wait table-exists --table-name "$TABLE"
  ok "lock table $TABLE created"
fi

ensure_bucket "$INCIDENTS_BUCKET" incident-archive
aws s3api put-bucket-lifecycle-configuration --bucket "$INCIDENTS_BUCKET" --lifecycle-configuration \
  '{"Rules":[{"ID":"expire-incident-reports","Status":"Enabled","Filter":{"Prefix":"incidents/"},"Expiration":{"Days":365}}]}' >/dev/null
ok "incident archive: reports expire after 365 days"

# Monthly cost budget (Part 1): 10 USD, e-mail at 80% of the actual spend and at 100% of the forecast.
# The address comes from BUDGET_EMAIL and is never written to the repository; without it the budget is
# created without notifications. An existing budget is left as it is (its notifications included).
BUDGET=parcelpilot-monthly
if aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name "$BUDGET" >/dev/null 2>&1; then
  ok "budget $BUDGET exists"
else
  notifications=()
  if [[ -n "${BUDGET_EMAIL:-}" ]]; then
    notifications=(--notifications-with-subscribers "$(jq -nc --arg e "$BUDGET_EMAIL" '[
      {Notification: {NotificationType: "ACTUAL", ComparisonOperator: "GREATER_THAN", Threshold: 80, ThresholdType: "PERCENTAGE"},
       Subscribers: [{SubscriptionType: "EMAIL", Address: $e}]},
      {Notification: {NotificationType: "FORECASTED", ComparisonOperator: "GREATER_THAN", Threshold: 100, ThresholdType: "PERCENTAGE"},
       Subscribers: [{SubscriptionType: "EMAIL", Address: $e}]}]')")
  fi
  aws budgets create-budget --account-id "$ACCOUNT_ID" --budget "$(jq -nc --arg n "$BUDGET" '{BudgetName: $n,
    BudgetLimit: {Amount: "10", Unit: "USD"}, TimeUnit: "MONTHLY", BudgetType: "COST"}')" "${notifications[@]}" 2>/dev/null \
    || { echo "   budget $BUDGET could not be created (AWS error hidden: it contains the session e-mail)" >&2; exit 1; }
  ok "budget $BUDGET created (10 USD/month${BUDGET_EMAIL:+, e-mail alerts at 80% actual and 100% forecast})"
fi
