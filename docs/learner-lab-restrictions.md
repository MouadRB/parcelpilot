# AWS Academy Learner Lab: restrictions met and how ParcelPilot handles them

The project runs in an AWS Academy Learner Lab account (us-east-1). The lab is a normal AWS account with an
organisation policy on top: some actions are denied, IAM is closed, and the credentials last one session.
Each row below was observed during the project, not assumed; the last column says where the workaround lives.

## Identity and permissions

| Restriction | Effect on the project | Workaround | Where |
|---|---|---|---|
| **No IAM role, user, policy or access key can be created.** Only the pre-made `LabRole` (and its instance profile `LabInstanceProfile`) exists. | No dedicated role for EKS, the nodes, the EBS CSI driver, Jenkins or the Lambda; no IRSA or EKS Pod Identity for pods. | Everything runs as `LabRole`: EKS control plane, node group, EBS CSI driver (through the node role), Jenkins (instance profile), Lambda. Terraform creates no IAM resource. | `terraform/eks.tf`, `jenkins.tf`, `serverless.tf` |
| **Pods have no role of their own** (no IRSA). | `cart-service` must still reach DynamoDB. | Pods use the node's `LabRole` through the EC2 metadata service. The launch template keeps IMDSv2 mandatory with a **hop limit of 2** (a pod is one network hop further than the node). The Jenkins instance keeps a hop limit of 1, so build containers cannot borrow its role. | `terraform/eks.tf` (launch template) |
| **An IAM principal can have only one EKS access entry**, and EKS already maps `LabRole` to the worker nodes (`system:nodes`). | Jenkins, running as `LabRole`, cannot be granted deploy rights in the cluster. | A Kubernetes ServiceAccount `jenkins-deployer` with a Role limited to the Deployments of `retail` (no Secrets). Its token kubeconfig is stored in SSM Parameter Store and read by the pipeline. Less privilege than the `system:masters` mapping the assignment suggests. | `k8s/ci/jenkins-deployer.yaml`, `scripts/jenkins.sh deployer` |
| **The cluster creator is the student's session role** (`voclabs`), not `LabRole`. | Only the operator's identity is cluster admin. | Expected; the operator uses `aws eks update-kubeconfig`, Jenkins the ServiceAccount above. | `scripts/infra.sh` |

## Denied API calls

| Restriction | Effect on the project | Workaround | Where |
|---|---|---|---|
| **`s3:GetBucketObjectLockConfiguration` is explicitly denied.** The Terraform `aws_s3_bucket` resource reads it after every creation. | Terraform cannot create any S3 bucket: the state bucket failed on the first apply (see the post-mortem), and the incident archive of Part 9 would fail the same way. | Both buckets (and the lock table and budget) are created by an idempotent AWS CLI script, run once per account and kept between sessions. Terraform only references them. | `scripts/bootstrap-state.sh`, `docs/postmortem/2026-12-08-terraform-state-bucket.md` |
| **AWS error messages contain the student's e-mail address** (the assumed-role session name). | Raw errors in logs, reports or screenshots would publish personal data. | Scripts hide AWS error text and print their own message; evidence files are checked before they are committed. | `scripts/aws-leftovers.sh`, `security-check.sh`, `bootstrap-state.sh` |

## Sessions and credentials

| Restriction | Effect on the project | Workaround | Where |
|---|---|---|---|
| **Sessions last 4 hours; credentials are temporary** and change at every session start. | Nothing can rely on a stored AWS key; the whole platform must be rebuilt quickly. | Credentials are pasted into `~/.aws/credentials` (mode 600) at each session, never into the repository (`scripts/check-secrets.sh`). One command rebuilds everything in about 30 minutes: `scripts/up.sh`. Jenkins is configured entirely as code (JCasC), so it is recreated, not restored. | `scripts/up.sh`, `terraform/jenkins-casc.yaml.tftpl` |
| **When the lab is stopped, every call except `sts:GetCallerIdentity` is denied** (policy `voc-cancel-cred`). | A check script that treats "access denied" as "nothing found" reports a false ALL CLEAR. | `aws-leftovers.sh` and `security-check.sh` fail closed: a check that could not run is reported as such and the script exits with an error. | `scripts/aws-leftovers.sh`, `scripts/security-check.sh` |
| **Resources keep running (and billing) when the session ends**; the lab budget is shared by the whole course. | An EKS cluster left overnight costs several dollars. | Mandatory teardown at the end of each session, with a CLI-verified ALL CLEAR; a 10 USD monthly budget with e-mail alerts. | `scripts/cleanup.sh`, `scripts/bootstrap-state.sh` |

## Capacity and cost choices forced by the lab

| Constraint | Effect | Choice made | Where |
|---|---|---|---|
| **2 × t3.medium nodes** (assignment) | 17 pods per node with the default VPC CNI; ~3.3 GiB allocatable memory per node. | VPC CNI **prefix delegation** (110 pods per node), one PostgreSQL for the 7 databases, replica counts and requests sized in Part 3, Alertmanager disabled. | `terraform/addons.tf`, `eks.tf`, `k8s/overlays/eks`, Part 3 report |
| **No NAT gateway** (assignment, ~32 USD/month each) | Nodes need a public IP to reach ECR, the EKS API and Docker Hub. | Public subnets with `map_public_ip_on_launch`; node security group closed to inbound internet traffic except the load balancer's NodePort. | `terraform/network.tf` |
| **EKS extended support** costs 0.60 USD/h instead of 0.10 USD/h | Versions 1.30 to 1.34 were already in extended support. | Kubernetes **1.35** (oldest version in standard support), upgrade policy `STANDARD`. | `terraform/eks.tf` |

## Network surprises found in the lab sessions

| Observation | Fix |
|---|---|
| Inside the VPC the EKS endpoint name resolves to its **private** addresses, which only admitted the nodes: the first Jenkins deploy timed out. | Rule 443 from the Jenkins security group to the cluster security group (`terraform/jenkins.tf`). |
| The operator's home IP changed during a session, locking Jenkins (port 8080 is open to that IP only). | `./scripts/infra.sh plan` replaces the one rule; nothing else is touched. |
| Kubernetes opens ICMP type 3 code 4 (Path MTU Discovery) to the internet for the load balancer. | Accepted by `security-check.sh`: it opens no port, and blocking it breaks large responses. |
