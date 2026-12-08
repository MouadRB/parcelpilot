#!/usr/bin/env bash
# Fails if the repository contains AWS access keys or committed Terraform state /
# credential files. Mini-project requirement: "exclusive use of LabRole, zero AWS keys in Git".
# Usage: ./scripts/check-secrets.sh   (also used as a CI stage)
set -euo pipefail
cd "$(dirname "$0")/.."

status=0
# AWS access key ids (AKIA = long-term, ASIA = temporary STS) and secret-key assignments
if git grep -nIE '(AKIA|ASIA)[0-9A-Z]{16}|aws_secret_access_key[[:space:]]*[=:][[:space:]]*[A-Za-z0-9/+]{40}' -- . ':!package-lock.json' ':!ui/package-lock.json'; then
  echo "✘ AWS credentials found in tracked files" >&2
  status=1
fi
# files that must never be versioned
if git ls-files | grep -nE '(^|/)(\.terraform/|terraform\.tfstate|credentials$|kubeconfig$|secrets\.env$)|\.tfvars$'; then
  echo "✘ Terraform state, tfvars or credential files are tracked" >&2
  status=1
fi
((status == 0)) && echo "✔ No AWS keys, Terraform state or credential files in the repository"
exit $status
