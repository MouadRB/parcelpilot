# Remote-state bootstrap (run once per AWS account, local state).
# Creates the S3 bucket that stores the state of the main stack (terraform/) and the DynamoDB
# table that locks it. It cannot use the S3 backend itself: the bucket does not exist yet.
terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "6.74.0" }
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Project = "parcelpilot", ManagedBy = "terraform", Stack = "bootstrap" }
  }
}

variable "region" {
  type    = string
  default = "us-east-1"
}

data "aws_caller_identity" "current" {}

locals {
  # bucket names are global: the account id makes it unique
  state_bucket = "parcelpilot-tfstate-${data.aws_caller_identity.current.account_id}"
}

resource "aws_s3_bucket" "state" {
  bucket = local.state_bucket
}

# every state write is kept as a version: a broken apply can be rolled back to the previous state
resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

# the state contains resource details: never public
resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# old state versions are deleted after 30 days (storage cost)
resource "aws_s3_bucket_lifecycle_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    id     = "expire-old-state-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration { noncurrent_days = 30 }
  }
}

# lock table: Terraform writes an item with key LockID during plan/apply, so two runs (laptop and
# Jenkins) can never modify the infrastructure at the same time
resource "aws_dynamodb_table" "locks" {
  name         = "parcelpilot-tf-locks"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "LockID"

  attribute {
    name = "LockID"
    type = "S"
  }
}

output "state_bucket" {
  value = aws_s3_bucket.state.bucket
}

output "lock_table" {
  value = aws_dynamodb_table.locks.name
}
