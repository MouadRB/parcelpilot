# Offline tests of the plan with a mocked AWS provider (no AWS account, no cost):
#   terraform init -backend=false && terraform test
mock_provider "aws" {
  mock_data "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/LabRole" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_eks_addon_version" {
    defaults = { version = "v1.0.0-eksbuild.1" }
  }
  mock_resource "aws_launch_template" {
    defaults = { id = "lt-0123456789abcdef0", latest_version = 1 }
  }
}

run "network_two_public_subnets_no_nat" {
  command = plan

  assert {
    condition     = length(aws_subnet.public) == 2 && aws_subnet.public[0].availability_zone != aws_subnet.public[1].availability_zone
    error_message = "two subnets in two different availability zones"
  }
  assert {
    condition     = alltrue([for s in aws_subnet.public : s.map_public_ip_on_launch && s.tags["kubernetes.io/role/elb"] == "1"])
    error_message = "subnets must be public and tagged for internet-facing load balancers"
  }
  assert {
    condition     = one(aws_route_table.public.route).cidr_block == "0.0.0.0/0"
    error_message = "the only route leaves through the internet gateway (no NAT gateway)"
  }
}

run "eks_uses_labrole_and_standard_support" {
  command = plan

  assert {
    condition     = aws_eks_cluster.main.name == "eks-parcelpilot" && aws_eks_cluster.main.version == "1.35"
    error_message = "cluster eks-parcelpilot, version 1.35"
  }
  assert {
    condition     = aws_eks_cluster.main.role_arn == "arn:aws:iam::123456789012:role/LabRole" && aws_eks_node_group.workers.node_role_arn == "arn:aws:iam::123456789012:role/LabRole"
    error_message = "control plane and nodes must use LabRole"
  }
  assert {
    condition     = aws_eks_cluster.main.upgrade_policy[0].support_type == "STANDARD"
    error_message = "extended support must be disabled (cost)"
  }
  assert {
    condition     = aws_eks_cluster.main.access_config[0].authentication_mode == "API_AND_CONFIG_MAP"
    error_message = "access entries + aws-auth fallback"
  }
}

run "two_t3_medium_nodes_with_110_pods" {
  command = plan

  assert {
    condition     = aws_eks_node_group.workers.instance_types == tolist(["t3.medium"]) && aws_eks_node_group.workers.scaling_config[0].desired_size == 2 && aws_eks_node_group.workers.scaling_config[0].max_size == 3
    error_message = "2 t3.medium nodes, at most 3"
  }
  assert {
    condition     = jsondecode(aws_eks_addon.vpc_cni.configuration_values).env.ENABLE_PREFIX_DELEGATION == "true"
    error_message = "VPC CNI prefix delegation must be enabled"
  }
  assert {
    condition     = jsondecode(aws_eks_addon.vpc_cni.configuration_values).enableNetworkPolicy == "true"
    error_message = "NetworkPolicies must be enforced"
  }
  assert {
    condition     = strcontains(base64decode(aws_launch_template.workers.user_data), "maxPods: 110")
    error_message = "kubelet must accept 110 pods"
  }
  assert {
    condition     = aws_launch_template.workers.metadata_options[0].http_put_response_hop_limit == 2 && aws_launch_template.workers.metadata_options[0].http_tokens == "required"
    error_message = "IMDSv2 with 2 hops so pods can use the node's LabRole"
  }
}

run "registry_and_tables" {
  command = plan

  assert {
    condition     = length(aws_ecr_repository.app) == 9 && alltrue([for r in aws_ecr_repository.app : startswith(r.name, "parcelpilot/")])
    error_message = "9 ECR repositories parcelpilot/<name>"
  }
  assert {
    condition     = aws_dynamodb_table.carts.name == "parcelpilot-carts" && aws_dynamodb_table.carts.hash_key == "id" && aws_dynamodb_table.carts.billing_mode == "PAY_PER_REQUEST"
    error_message = "carts table: key id, on-demand"
  }
  assert {
    condition     = aws_dynamodb_table.incidents.name == "parcelpilot-incidents"
    error_message = "incidents table"
  }
}

run "rejects_invalid_node_scaling" {
  command = plan
  variables {
    node_scaling = { desired = 4, min = 1, max = 3 }
  }
  expect_failures = [var.node_scaling]
}
