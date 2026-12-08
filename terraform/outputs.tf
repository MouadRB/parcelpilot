output "account_id" {
  value = data.aws_caller_identity.current.account_id
}

output "region" {
  value = var.region
}

output "cluster_name" {
  value = aws_eks_cluster.main.name
}

output "cluster_version" {
  value = aws_eks_cluster.main.version
}

output "kubeconfig_command" {
  value = "aws eks update-kubeconfig --region ${var.region} --name ${aws_eks_cluster.main.name}"
}

output "ecr_registry" {
  value = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${var.region}.amazonaws.com"
}

output "ecr_repository_urls" {
  value = { for name, repo in aws_ecr_repository.app : name => repo.repository_url }
}

output "carts_table" {
  value = aws_dynamodb_table.carts.name
}

output "incidents_table" {
  value = aws_dynamodb_table.incidents.name
}

output "node_group" {
  value = aws_eks_node_group.workers.node_group_name
}

output "jenkins_url" {
  description = "Jenkins UI (null unless jenkins_enabled). Admin password: ./scripts/jenkins.sh password"
  value       = var.jenkins_enabled ? "http://${aws_eip.jenkins[0].public_ip}:8080" : null
}

output "jenkins_webhook_url" {
  description = "Payload URL of the GitHub push webhook (./scripts/jenkins.sh webhook creates it)"
  value       = var.jenkins_enabled ? "http://${aws_eip.jenkins[0].public_ip}:8080/github-webhook/" : null
}
