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
  mock_data "aws_ssm_parameter" {
    defaults = { value = "ami-0123456789abcdef0" }
  }
  mock_resource "aws_eip" {
    defaults = { id = "eipalloc-0123456789abcdef0", public_ip = "203.0.113.10" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:123456789012:parcelpilot-alarms" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { arn = "arn:aws:lambda:us-east-1:123456789012:function:parcelpilot-incident-recorder" }
  }
  mock_resource "aws_eks_node_group" {
    defaults = { resources = [{ autoscaling_groups = [{ name = "eks-workers-asg" }], remote_access_security_group_id = "" }] }
  }
  mock_resource "aws_launch_template" {
    defaults = { id = "lt-0123456789abcdef0", latest_version = 1 }
  }
}

mock_provider "http" {}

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

run "jenkins_off_by_default" {
  command = plan

  assert {
    condition     = length(aws_instance.jenkins) == 0 && length(aws_eip.jenkins) == 0 && length(aws_security_group.jenkins) == 0
    error_message = "Jenkins must cost nothing unless jenkins_enabled = true"
  }
}

run "jenkins_server" {
  command = apply # mocked providers: offline; apply so the Elastic IP (and the URL in user-data) are known

  variables {
    jenkins_enabled = true
  }
  override_data {
    target = data.http.caller_ip[0]
    values = { response_body = "198.51.100.7\n" }
  }
  override_data {
    target = data.http.github_meta[0]
    values = { response_body = "{\"hooks\": [\"192.30.252.0/22\", \"185.199.108.0/22\", \"2a0a:a440::/29\"]}" }
  }

  assert {
    condition     = aws_instance.jenkins[0].iam_instance_profile == "LabInstanceProfile" && aws_instance.jenkins[0].instance_type == "t3.medium"
    error_message = "Jenkins runs as LabRole through LabInstanceProfile (no stored AWS key)"
  }
  assert {
    condition     = aws_instance.jenkins[0].metadata_options[0].http_tokens == "required" && aws_instance.jenkins[0].metadata_options[0].http_put_response_hop_limit == 1
    error_message = "IMDSv2 only, and build containers must not reach the instance role"
  }
  assert {
    condition     = aws_instance.jenkins[0].root_block_device[0].encrypted && aws_instance.jenkins[0].root_block_device[0].volume_type == "gp3"
    error_message = "encrypted gp3 root volume"
  }
  assert {
    condition     = toset([for r in aws_vpc_security_group_ingress_rule.jenkins_http : r.cidr_ipv4]) == toset(["198.51.100.7/32", "192.30.252.0/22", "185.199.108.0/22"])
    error_message = "8080 open only to the caller and to the IPv4 GitHub webhook ranges"
  }
  assert {
    condition     = alltrue([for r in aws_vpc_security_group_ingress_rule.jenkins_http : r.from_port == 8080 && r.to_port == 8080])
    error_message = "no port other than 8080 (no SSH)"
  }
  assert {
    condition     = strcontains(aws_instance.jenkins[0].user_data, "JENKINS_VERSION=2.580.2") && strcontains(aws_instance.jenkins[0].user_data, "http://203.0.113.10:8080/") && strcontains(aws_instance.jenkins[0].user_data, "githubPush()")
    error_message = "user-data pins Jenkins, knows its Elastic IP URL and embeds the JCasC job"
  }
  assert {
    condition     = !strcontains(aws_instance.jenkins[0].user_data, "AKIA") && strcontains(aws_instance.jenkins[0].user_data, "$${JENKINS_ADMIN_PASSWORD}")
    error_message = "no secret in user-data: the admin password is generated on the instance"
  }
  assert {
    # the secret block runs with xtrace off: set -x would print the generated values to the console output
    condition     = length(regexall("set \\+x[\\s\\S]*ADMIN_PASSWORD=\\$\\(openssl[\\s\\S]*put-parameter[\\s\\S]*secrets.env[\\s\\S]*\\nset -x\\n", aws_instance.jenkins[0].user_data)) == 1
    error_message = "tracing must be off while the secrets are generated and stored"
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.eks_api_from_jenkins[0].from_port == 443 && aws_vpc_security_group_ingress_rule.eks_api_from_jenkins[0].referenced_security_group_id == aws_security_group.jenkins[0].id
    error_message = "Jenkins reaches the private EKS endpoint on 443, from its own security group only"
  }
}

run "cpu_alarm_to_lambda_incident_recorder" {
  command = apply # mocked providers: offline; apply so the alarm dimension (node group ASG) is known

  assert {
    condition = (aws_cloudwatch_metric_alarm.node_cpu_high.namespace == "AWS/EC2" &&
      aws_cloudwatch_metric_alarm.node_cpu_high.metric_name == "CPUUtilization" &&
      aws_cloudwatch_metric_alarm.node_cpu_high.threshold == 75 &&
      aws_cloudwatch_metric_alarm.node_cpu_high.comparison_operator == "GreaterThanThreshold" &&
    aws_cloudwatch_metric_alarm.node_cpu_high.dimensions["AutoScalingGroupName"] == "eks-workers-asg")
    error_message = "the alarm watches the average CPU of the node group's Auto Scaling group, above 75%"
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.node_cpu_high.period == 60 && one(aws_launch_template.workers.monitoring).enabled
    error_message = "1-minute alarm periods need detailed monitoring on the nodes"
  }
  assert {
    condition     = toset(aws_cloudwatch_metric_alarm.node_cpu_high.alarm_actions) == toset([aws_sns_topic.alarms.arn])
    error_message = "the alarm publishes to the SNS topic"
  }
  assert {
    condition     = aws_sns_topic_subscription.incident_recorder.protocol == "lambda" && aws_sns_topic_subscription.incident_recorder.endpoint == aws_lambda_function.incident_recorder.arn
    error_message = "the topic invokes the Lambda"
  }
  assert {
    condition     = aws_lambda_permission.sns_invoke.principal == "sns.amazonaws.com" && aws_lambda_permission.sns_invoke.source_arn == aws_sns_topic.alarms.arn
    error_message = "only this SNS topic may invoke the function"
  }
  assert {
    condition     = aws_lambda_function.incident_recorder.role == "arn:aws:iam::123456789012:role/LabRole" && startswith(aws_lambda_function.incident_recorder.runtime, "python3.")
    error_message = "Python Lambda running as LabRole"
  }
  assert {
    condition = (aws_lambda_function.incident_recorder.environment[0].variables["INCIDENTS_TABLE"] == "parcelpilot-incidents" &&
    aws_lambda_function.incident_recorder.environment[0].variables["INCIDENTS_BUCKET"] == "parcelpilot-incidents-123456789012")
    error_message = "the Lambda writes to the incidents table and the per-account archive bucket"
  }
}
