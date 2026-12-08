# Post-mortem: the Terraform state bucket could not be created in the Learner Lab

| | |
|---|---|
| **Date** | 2026-12-08, Learner Lab session 1 (times in UTC) |
| **Duration** | 2 min 33 s, from the failed apply (16:09:47) to a working remote backend (16:12:20) |
| **Severity** | Low: blocked the infrastructure build; no application running yet, no data lost, no cost |
| **Format** | Blameless: it describes what the system and the process allowed, not who made a mistake |

## Summary
The first step on AWS creates the storage for Terraform's remote state: an S3 bucket and a DynamoDB lock
table, built by a small Terraform stack (`terraform/bootstrap`, local state). The apply created both, then
failed on the bucket: the AWS provider reads the bucket's Object Lock configuration after creating it, and the
Learner Lab organisation denies that call. The table existed, the bucket existed but was half configured, and
Terraform considered the bucket failed. The bootstrap was rewritten as an idempotent AWS CLI script, which
adopted both resources and finished the configuration, and the main pipeline then ran against the real backend.

## Impact
- The EKS build (stages 3 to 8 of `scripts/infra.sh`) could not start until the backend existed.
- For 66 s (16:10:18 to 16:11:24) the state bucket existed without versioning, without a public access block
  and without a lifecycle rule. It was empty during that time.
- The AWS error message contained the lab user's e-mail address (the assumed-role session name).

## Timeline (UTC)
| Time | Event |
|---|---|
| 16:09:06 | Session credentials installed (`~/.aws/credentials`, mode 600); identity `voclabs` confirmed |
| 16:09:44 | Budget `parcelpilot-monthly` (10 USD) created |
| 16:09:47 | `terraform apply` of the bootstrap stack |
| 16:10:18 | Lock table created (12 s); **bucket fails**: `403 AccessDenied ... s3:GetBucketObjectLockConfiguration ... explicit deny` |
| 16:10:41 | Inspection with the CLI: bucket exists, default AES-256 only, no versioning, no lifecycle |
| 16:10:56 | `scripts/bootstrap-state.sh` written (CLI) and run twice: the second run changes nothing (idempotent) |
| 16:11:32 | Script wired as stage 2 of `infra.sh`; the bootstrap Terraform stack removed |
| 16:12:20 | **Resolved**: `infra.sh plan` stages 1-5 pass against the real S3 backend and lock (35 resources to create) |
| 16:25:01 | `infra.sh up` starts; 35 resources created, cluster ACTIVE |

## Root cause
The Learner Lab account is governed by an organisation policy that denies `s3:GetBucketObjectLockConfiguration`.
The AWS provider's `aws_s3_bucket` resource calls it after every create and every refresh, so **this Terraform
resource can never succeed in this account**, whatever its arguments. Our design assumed Terraform could manage
every AWS resource we need; the restrictions of the Learner Lab were verified for IAM (LabRole) but not for S3.

## Contributing factors
- The offline tests (`terraform test` with a mocked provider) cannot see permission denials: they validated the
  stack, not the account.
- The bootstrap stack had to exist before the backend (state stored locally): a failure leaves resources that
  only a local file knows about.

## Detection and resolution
Detected immediately by the apply error, which names the denied action and the "explicit deny". Before changing
anything, the partial resources were inspected; the fix reused them instead of deleting and retrying. The CLI
script creates or adopts the bucket and the table, then (re)applies versioning, encryption, public access block,
lifecycle and tags at every run, so a half-configured bucket is repaired by simply running it again.

## What went well / what went badly
- **Well:** the failure happened at the very first, free step; the error was explicit; the partial state was
  inspected before acting; the fix is idempotent and runs at every session.
- **Badly:** the S3 permission was not probed before the design was fixed; the bucket briefly existed without its
  protections; a personal e-mail address appeared in tool output.

## Action items
| Action | Status |
|---|---|
| Replace the bootstrap stack by the idempotent `scripts/bootstrap-state.sh` (stage 2 of `infra.sh`) | Done (P1, `61b7070`) |
| Create the Part 9 incident archive bucket with the same script instead of `aws_s3_bucket` | Done (P9, `a6aa346`) |
| Hide AWS error messages (they carry the e-mail) and treat any denied call as "not checked", never as "clean", in the check scripts | Done (P10: `aws-leftovers.sh`, `security-check.sh`) |
| Add an HTTPS-only bucket policy to both buckets | Done (P9) |
| Document the Learner Lab restrictions met (IAM roles, S3 Object Lock read, LabRole as the only role) | Done (P11, `docs/learner-lab-restrictions.md`) |
