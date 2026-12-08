#!/usr/bin/env bash
# Creates the Terraform remote state storage (Part 1), once per AWS account. Idempotent.
#   S3 bucket  parcelpilot-tfstate-<account>  versioned, encrypted, private, old versions expire after 30 days
#   DynamoDB   parcelpilot-tf-locks           key LockID (String), on-demand
# AWS CLI and not Terraform: (1) the backend cannot keep its own state in a bucket that does not exist
# yet, and (2) the Learner Lab organisation policy denies s3:GetBucketObjectLockConfiguration, which
# Terraform's aws_s3_bucket reads after every create, so the Terraform resource always fails there.
set -euo pipefail
REGION=${AWS_REGION:-us-east-1}
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="parcelpilot-tfstate-$ACCOUNT_ID"
TABLE=parcelpilot-tf-locks
ok() { printf '   \033[32m✔\033[0m %s\n' "$*"; }

if aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  ok "bucket $BUCKET exists"
else
  # us-east-1 is the only region that refuses a LocationConstraint
  if [[ "$REGION" == us-east-1 ]]; then aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  else aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null; fi
  ok "bucket $BUCKET created"
fi
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration \
  '{"Rules":[{"ID":"expire-old-state-versions","Status":"Enabled","Filter":{},"NoncurrentVersionExpiration":{"NoncurrentDays":30}}]}' >/dev/null
aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging "TagSet=[{Key=Project,Value=parcelpilot},{Key=ManagedBy,Value=bootstrap-state.sh}]"
ok "versioning, AES-256 encryption, public access blocked, 30-day expiry of old versions"

if aws dynamodb describe-table --table-name "$TABLE" >/dev/null 2>&1; then
  ok "lock table $TABLE exists"
else
  aws dynamodb create-table --table-name "$TABLE" --billing-mode PAY_PER_REQUEST \
    --attribute-definitions AttributeName=LockID,AttributeType=S --key-schema AttributeName=LockID,KeyType=HASH \
    --tags "Key=Project,Value=parcelpilot" "Key=ManagedBy,Value=bootstrap-state.sh" >/dev/null
  aws dynamodb wait table-exists --table-name "$TABLE"
  ok "lock table $TABLE created"
fi
