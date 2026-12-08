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
The same stack also holds the Jenkins server (Part 7, optional) and the CloudWatch → SNS → Lambda chain (Part 9), below.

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

## Incident recording (Part 9)

`serverless.tf`: CloudWatch alarm on the average CPU of the node group (> 75% for 3 one-minute points;
detailed monitoring is on in the launch template) → SNS topic `parcelpilot-alarms` → Lambda
`parcelpilot-incident-recorder` (LabRole) → DynamoDB `parcelpilot-incidents` + S3
`parcelpilot-incidents-<account>`. Details and tests: `lambda/README.md`. Session tests:

```bash
./scripts/incidents.sh force     # forced ALARM → one incident in DynamoDB + one JSON report in S3
./scripts/incidents.sh stress    # real load on both nodes → alarm after about 3-5 minutes → incident
./scripts/incidents.sh stress-stop && ./scripts/incidents.sh history
```

## Whole session and Part 10 tests

```bash
./scripts/up.sh                 # infra + app + monitoring (+ Jenkins identity): about 25 minutes
./scripts/hpa-test.sh           # k6 on the storefront: HPA 2 -> up to 5 -> back to 2, errors < 1%
./scripts/rollout-test.sh       # rolling update + rollback under continuous traffic: zero failed requests
./scripts/security-check.sh     # repository, cluster and account checklist (PASS / WARN / FAIL)
./scripts/cleanup.sh            # infra.sh down + aws-leftovers.sh: "ALL CLEAR" before ending the lab
```

Evidence goes to `results/p10/` (git-ignored). `aws-leftovers.sh` and `security-check.sh` never report a check
they could not run as passed: with a stopped lab every call is denied, and they say so. The post-mortem of the
first session is in `docs/postmortem/`.
