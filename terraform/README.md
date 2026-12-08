# Terraform — ParcelPilot on AWS (Learner Lab)

Remote state: S3 bucket `parcelpilot-tfstate-<account>` + DynamoDB lock table `parcelpilot-tf-locks`, created
by `scripts/bootstrap-state.sh` (AWS CLI: the Learner Lab denies `s3:GetBucketObjectLockConfiguration`, which the
Terraform `aws_s3_bucket` resource always reads, and a backend cannot hold its own state anyway).

| Stack | State | Creates |
|---|---|---|
| `terraform/` | S3 backend, DynamoDB + S3 lock | VPC (2 public subnets, IGW, no NAT), 9 ECR repositories, DynamoDB `parcelpilot-carts` / `parcelpilot-incidents`, EKS `eks-parcelpilot` (1.35, LabRole) + 2 × t3.medium, add-ons (vpc-cni with prefix delegation, kube-proxy, CoreDNS, EBS CSI, metrics-server) |

No IAM role is created: everything runs as the lab's `LabRole`.

```bash
./scripts/infra.sh plan     # preflight, remote state, init, fmt/validate/test, saved plan
./scripts/infra.sh up       # ... + apply, kubeconfig, verification (~15-20 min)
./scripts/infra.sh verify   # checks only
./scripts/infra.sh down     # load balancers + volumes first, then terraform destroy
```

Offline (no AWS account): `cd terraform && terraform init -backend=false && terraform test`.
Jenkins EC2 (Part 7) and the CloudWatch → SNS → Lambda resources (Part 9) are added to this stack later.
