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

## Jenkins CI/CD server (Part 7)

`jenkins.tf` creates it only when `jenkins_enabled = true`: Amazon Linux 2023 on a t3.medium in a public
subnet, an Elastic IP (stable webhook URL), the `LabInstanceProfile` (LabRole: ECR push, SSM, EKS API with no
stored AWS key), IMDSv2 with hop limit 1, an encrypted 30 GiB gp3 disk, and port 8080 open only to your IP and
GitHub's webhook ranges (no SSH). The user-data (`jenkins-user-data.sh.tftpl`) installs pinned versions of
Jenkins, its plugins, Docker, Node 22, Trivy and kubectl, generates the admin password and the webhook secret
into SSM Parameter Store, and configures everything with JCasC (`jenkins-casc.yaml.tftpl`): security, the
`parcelpilot` pipeline job (`Jenkinsfile`) and its GitHub push trigger.

Session runbook:

```bash
export TF_VAR_jenkins_enabled=true
./scripts/infra.sh up                 # cluster + Jenkins (keep the variable set for later plans)
./scripts/k8s-deploy.sh eks           # the app must exist before the pipeline can update it
./scripts/jenkins.sh setup            # jenkins-deployer ServiceAccount -> kubeconfig in SSM
./scripts/jenkins.sh status           # wait for "setup finished" (about 5 minutes after boot)
./scripts/jenkins.sh password         # log in as admin at the printed URL
./scripts/jenkins.sh webhook          # GitHub push webhook, signed with the secret
git commit … && git push              # the pipeline starts by itself
./scripts/infra.sh down               # also deletes the SSM parameters
```

Inside the cluster Jenkins is not LabRole: EKS already maps LabRole to the worker nodes, and an IAM principal
can only have one access entry. The pipeline uses the `jenkins-deployer` ServiceAccount
(`k8s/ci/jenkins-deployer.yaml`), which may only update the Deployments of the `retail` namespace.
