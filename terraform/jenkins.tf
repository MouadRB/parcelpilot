# Jenkins CI/CD server (Part 7), created only when jenkins_enabled = true.
# One EC2 instance in a public subnet with an Elastic IP (stable webhook URL). It runs as LabRole through
# LabInstanceProfile: ECR push, SSM parameters and EKS calls need no stored AWS key. Port 8080 is open only
# to the caller's IP and to GitHub's webhook ranges; there is no SSH (logs: aws ec2 get-console-output).
# Inside the cluster Jenkins uses the jenkins-deployer ServiceAccount (k8s/ci/), not LabRole: LabRole is
# already the node role, and an IAM principal can only have one EKS access entry.

locals {
  jenkins_count = var.jenkins_enabled ? 1 : 0
  jenkins_ssm   = "/${var.project}/jenkins" # admin-password, webhook-secret, kubeconfig (SecureString)
  jenkins_ingress_cidrs = var.jenkins_enabled ? distinct(concat(
    ["${chomp(data.http.caller_ip[0].response_body)}/32"],
    [for cidr in jsondecode(data.http.github_meta[0].response_body).hooks : cidr if !strcontains(cidr, ":")],
    var.jenkins_allowed_cidrs,
  )) : []
}

data "http" "caller_ip" {
  count = local.jenkins_count
  url   = "https://checkip.amazonaws.com"
}

data "http" "github_meta" {
  count           = local.jenkins_count
  url             = "https://api.github.com/meta"
  request_headers = { Accept = "application/vnd.github+json" }
}

# latest Amazon Linux 2023 image, published by AWS in SSM
data "aws_ssm_parameter" "al2023" {
  count = local.jenkins_count
  name  = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

resource "aws_security_group" "jenkins" {
  count       = local.jenkins_count
  name        = "${var.project}-jenkins"
  description = "Jenkins UI and GitHub webhooks on 8080"
  vpc_id      = aws_vpc.main.id
  tags        = { Name = "${var.project}-jenkins" }
}

resource "aws_vpc_security_group_ingress_rule" "jenkins_http" {
  for_each          = toset(local.jenkins_ingress_cidrs)
  security_group_id = aws_security_group.jenkins[0].id
  description       = "Jenkins 8080"
  ip_protocol       = "tcp"
  from_port         = 8080
  to_port           = 8080
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_egress_rule" "jenkins_all" {
  count             = local.jenkins_count
  security_group_id = aws_security_group.jenkins[0].id
  description       = "GitHub, npm, Docker Hub, ECR, EKS API, AWS APIs"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

# allocated before the instance so the user-data knows its final URL (Jenkins URL, webhook URL)
resource "aws_eip" "jenkins" {
  count  = local.jenkins_count
  domain = "vpc"
  tags   = { Name = "${var.project}-jenkins" }
}

resource "aws_instance" "jenkins" {
  count                  = local.jenkins_count
  ami                    = data.aws_ssm_parameter.al2023[0].value
  instance_type          = var.jenkins_instance_type
  subnet_id              = aws_subnet.public[0].id
  vpc_security_group_ids = [aws_security_group.jenkins[0].id]
  iam_instance_profile   = "LabInstanceProfile" # LabRole: the only role the Learner Lab allows

  metadata_options {
    http_tokens                 = "required" # IMDSv2 only
    http_put_response_hop_limit = 1          # build containers cannot borrow the instance role
  }

  root_block_device {
    volume_type           = "gp3"
    volume_size           = 30 # Jenkins home, npm cache, Docker layers of 9 images, Trivy database
    encrypted             = true
    delete_on_termination = true
  }

  user_data = templatefile("${path.module}/jenkins-user-data.sh.tftpl", {
    region       = var.region
    cluster_name = aws_eks_cluster.main.name
    jenkins_url  = "http://${aws_eip.jenkins[0].public_ip}:8080/"
    repo_url     = var.jenkins_repo_url
    ssm_prefix   = local.jenkins_ssm
    casc = templatefile("${path.module}/jenkins-casc.yaml.tftpl", {
      jenkins_url = "http://${aws_eip.jenkins[0].public_ip}:8080/"
      repo_url    = var.jenkins_repo_url
    })
  })
  user_data_replace_on_change = true # a changed setup script rebuilds the server instead of drifting

  tags = { Name = "${var.project}-jenkins" }
}

resource "aws_eip_association" "jenkins" {
  count         = local.jenkins_count
  allocation_id = aws_eip.jenkins[0].id
  instance_id   = aws_instance.jenkins[0].id
}

# Inside the VPC the EKS endpoint name resolves to its PRIVATE addresses (endpoint_private_access = true), and
# the cluster security group only admits the nodes: without this rule kubectl from Jenkins times out (found on
# the first lab run). Private path, opened to the Jenkins security group only, nothing to the internet.
resource "aws_vpc_security_group_ingress_rule" "eks_api_from_jenkins" {
  count                        = local.jenkins_count
  security_group_id            = aws_eks_cluster.main.vpc_config[0].cluster_security_group_id
  referenced_security_group_id = aws_security_group.jenkins[0].id
  description                  = "Kubernetes API from Jenkins (private endpoint)"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}
