terraform {
  required_version = ">= 1.10"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "6.74.0" }
    archive = { source = "hashicorp/archive", version = "2.8.1" } # zip of the incident-recorder Lambda
    http    = { source = "hashicorp/http", version = "3.6.3" }    # caller IP and GitHub webhook ranges for the Jenkins firewall
  }

  # Remote state. The bucket name contains the account id, so it is passed at init time:
  #   terraform init -backend-config="bucket=parcelpilot-tfstate-<account id>"
  # (scripts/infra.sh does it). The bucket and the lock table come from scripts/bootstrap-state.sh.
  backend "s3" {
    key            = "parcelpilot/infra.tfstate"
    region         = "us-east-1"
    encrypt        = true
    dynamodb_table = "parcelpilot-tf-locks" # lock required by the mini-project (deprecated in Terraform >= 1.11 ...)
    use_lockfile   = true                   # ... so the S3 native lock file is used as well
  }
}

provider "aws" {
  region = var.region
  # every resource is tagged: the cost explorer and the cleanup checks find them by Project
  default_tags {
    tags = {
      Project     = var.project
      ManagedBy   = "terraform"
      Environment = "learner-lab"
    }
  }
}

data "aws_caller_identity" "current" {}

# The Learner Lab forbids creating IAM roles: every AWS service uses the pre-created LabRole.
data "aws_iam_role" "lab_role" {
  name = "LabRole"
}
