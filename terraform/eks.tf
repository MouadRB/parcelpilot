# EKS control plane + one managed node group, both running as LabRole.

resource "aws_eks_cluster" "main" {
  name     = "eks-${var.project}"
  role_arn = data.aws_iam_role.lab_role.arn
  version  = var.cluster_version

  vpc_config {
    subnet_ids              = aws_subnet.public[*].id
    endpoint_public_access  = true # kubectl from the laptop and from Jenkins
    endpoint_private_access = true # nodes reach the API server inside the VPC
    public_access_cidrs     = var.api_allowed_cidrs
  }

  access_config {
    # access entries (API) + the aws-auth ConfigMap kept as a fallback for Jenkins (Part 7)
    authentication_mode = "API_AND_CONFIG_MAP"
    # the Learner Lab user who runs terraform apply becomes cluster admin
    bootstrap_cluster_creator_admin_permissions = true
  }

  # STANDARD: the cluster is never moved to extended support ($0.60/h instead of $0.10/h)
  upgrade_policy {
    support_type = "STANDARD"
  }

  # vpc-cni, kube-proxy and CoreDNS are installed as managed add-ons (addons.tf) instead of the
  # unmanaged defaults, so their version and configuration (prefix delegation) live in Terraform
  bootstrap_self_managed_addons = false

  depends_on = [aws_route_table_association.public]
}

# Extra cluster admins (e.g. a Jenkins identity other than LabRole). Empty by default.
resource "aws_eks_access_entry" "admin" {
  for_each      = toset(var.admin_principal_arns)
  cluster_name  = aws_eks_cluster.main.name
  principal_arn = each.value
}

resource "aws_eks_access_policy_association" "admin" {
  for_each      = aws_eks_access_entry.admin
  cluster_name  = aws_eks_cluster.main.name
  principal_arn = each.value.principal_arn
  policy_arn    = "arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy"
  access_scope { type = "cluster" }
}

# Launch template without an AMI: EKS still chooses and updates the Amazon Linux 2023 image, the
# template only adds what the defaults lack.
resource "aws_launch_template" "workers" {
  name_prefix = "${var.project}-workers-"

  # IMDSv2 only, and 2 network hops so pods (one hop further than the node) can read the node's
  # LabRole credentials: cart-service -> DynamoDB, EBS CSI driver -> EC2 volumes
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  # 1-minute EC2 metrics (CloudWatch alarm of Part 9 reacts in about 3 minutes instead of 15): about
  # 0.003 USD per node-hour
  monitoring {
    enabled = true
  }

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_size           = 20
      volume_type           = "gp3"
      encrypted             = true
      delete_on_termination = true
    }
  }

  # nodeadm configuration merged by EKS into the node bootstrap: kubelet pod limit (Part 3)
  user_data = base64encode(<<-MIME
    MIME-Version: 1.0
    Content-Type: multipart/mixed; boundary="BOUNDARY"

    --BOUNDARY
    Content-Type: application/node.eks.aws

    ---
    apiVersion: node.eks.aws/v1alpha1
    kind: NodeConfig
    spec:
      kubelet:
        config:
          maxPods: ${var.node_max_pods}

    --BOUNDARY--
  MIME
  )

  tag_specifications {
    resource_type = "instance"
    tags          = { Name = "${var.project}-worker" }
  }
}

resource "aws_eks_node_group" "workers" {
  cluster_name    = aws_eks_cluster.main.name
  node_group_name = "${var.project}-workers"
  node_role_arn   = data.aws_iam_role.lab_role.arn
  subnet_ids      = aws_subnet.public[*].id
  ami_type        = "AL2023_x86_64_STANDARD"
  capacity_type   = "ON_DEMAND"
  instance_types  = [var.node_instance_type]

  launch_template {
    id      = aws_launch_template.workers.id
    version = aws_launch_template.workers.latest_version
  }

  scaling_config {
    desired_size = var.node_scaling.desired
    min_size     = var.node_scaling.min
    max_size     = var.node_scaling.max
  }

  # node replacement one at a time (PodDisruptionBudgets keep one replica of each service up)
  update_config {
    max_unavailable = 1
  }

  labels = { project = var.project }

  # nodes only become Ready with a pod network: the CNI must exist before them
  depends_on = [aws_eks_addon.vpc_cni, aws_eks_addon.kube_proxy]

  lifecycle {
    # the cluster autoscaler / manual scaling may change the desired size
    ignore_changes = [scaling_config[0].desired_size]
  }
}
