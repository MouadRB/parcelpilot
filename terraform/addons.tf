# EKS managed add-ons. Each version is the newest one published for the cluster version.

data "aws_eks_addon_version" "this" {
  for_each           = toset(concat(["vpc-cni", "kube-proxy", "coredns", "aws-ebs-csi-driver"], var.enable_metrics_server_addon ? ["metrics-server"] : []))
  addon_name         = each.key
  kubernetes_version = aws_eks_cluster.main.version
  most_recent        = true
}

# ---- before the nodes: pod network and service routing

# Amazon VPC CNI with prefix delegation: every ENI slot receives a /28 prefix (16 IPs) instead of
# one IP, so a t3.medium can run 110 pods instead of 17 (Part 3 capacity study). Its network policy
# agent enforces NetworkPolicies, which EKS ignores by default.
resource "aws_eks_addon" "vpc_cni" {
  cluster_name                = aws_eks_cluster.main.name
  addon_name                  = "vpc-cni"
  addon_version               = data.aws_eks_addon_version.this["vpc-cni"].version
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"
  configuration_values = jsonencode({
    # enforce Kubernetes NetworkPolicies (payment-service accepts only order-service and the gateway)
    enableNetworkPolicy = "true"
    env = {
      ENABLE_PREFIX_DELEGATION = "true"
      WARM_PREFIX_TARGET       = "1" # one spare /28 per node: fast pod start, few wasted IPs
    }
  })
}

resource "aws_eks_addon" "kube_proxy" {
  cluster_name                = aws_eks_cluster.main.name
  addon_name                  = "kube-proxy"
  addon_version               = data.aws_eks_addon_version.this["kube-proxy"].version
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"
}

# ---- after the nodes: these run as Deployments and need somewhere to schedule

resource "aws_eks_addon" "coredns" {
  cluster_name                = aws_eks_cluster.main.name
  addon_name                  = "coredns"
  addon_version               = data.aws_eks_addon_version.this["coredns"].version
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"
  depends_on                  = [aws_eks_node_group.workers]
}

# EBS CSI driver: creates the gp3 volumes of PostgreSQL, RabbitMQ and Prometheus. No IRSA role
# (the lab cannot create roles): it uses the node's LabRole through the instance metadata service.
resource "aws_eks_addon" "ebs_csi" {
  cluster_name                = aws_eks_cluster.main.name
  addon_name                  = "aws-ebs-csi-driver"
  addon_version               = data.aws_eks_addon_version.this["aws-ebs-csi-driver"].version
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"
  depends_on                  = [aws_eks_node_group.workers]
}

# metrics-server: CPU/memory metrics for the storefront HorizontalPodAutoscaler and kubectl top
resource "aws_eks_addon" "metrics_server" {
  count                       = var.enable_metrics_server_addon ? 1 : 0
  cluster_name                = aws_eks_cluster.main.name
  addon_name                  = "metrics-server"
  addon_version               = data.aws_eks_addon_version.this["metrics-server"].version
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"
  depends_on                  = [aws_eks_node_group.workers]
}
