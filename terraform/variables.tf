variable "region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "parcelpilot"
}

variable "cluster_version" {
  description = "EKS Kubernetes version. Oldest version in standard support (1.30 in the mini-project PDF is no longer available)."
  type        = string
  default     = "1.35"
}

variable "availability_zones" {
  description = "Two zones: EKS requires subnets in at least two AZs."
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b"]
  validation {
    condition     = length(var.availability_zones) >= 2
    error_message = "EKS needs subnets in at least two availability zones."
  }
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "node_instance_type" {
  type    = string
  default = "t3.medium"
}

variable "node_scaling" {
  description = "Managed node group size (mini-project: 2 nodes, up to 3)."
  type        = object({ desired = number, min = number, max = number })
  default     = { desired = 2, min = 1, max = 3 }
  validation {
    condition     = var.node_scaling.min <= var.node_scaling.desired && var.node_scaling.desired <= var.node_scaling.max
    error_message = "node_scaling must satisfy min <= desired <= max."
  }
}

variable "node_max_pods" {
  description = "Pods per node. 110 needs VPC CNI prefix delegation (Part 3: 17 pods per t3.medium is not enough at peak)."
  type        = number
  default     = 110
}

variable "api_allowed_cidrs" {
  description = "Networks allowed to reach the public Kubernetes API endpoint (laptop, Jenkins). Narrow it when the IPs are known."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "admin_principal_arns" {
  description = "Extra IAM principals given cluster-admin through EKS access entries. Not LabRole: it already has the node entry."
  type        = list(string)
  default     = []
}

variable "ecr_repositories" {
  description = "One ECR repository per image built from this repository (parcelpilot/<name>)."
  type        = set(string)
  default = [
    "auth-service", "customer-service", "inventory-service", "order-service", "payment-service",
    "shipping-service", "notification-service", "cart-service", "storefront",
  ]
}

variable "enable_metrics_server_addon" {
  description = "Install metrics-server as an EKS add-on (needed by the HorizontalPodAutoscaler)."
  type        = bool
  default     = true
}

# ---- Jenkins CI/CD server (Part 7) ----
variable "jenkins_enabled" {
  description = "Create the Jenkins EC2 server (export TF_VAR_jenkins_enabled=true). Off by default: sessions that do not need CI do not pay for it."
  type        = bool
  default     = false
}

variable "jenkins_instance_type" {
  description = "Jenkins runs the tests (Testcontainers) and the Docker builds itself: 4 GiB of memory is the comfortable minimum."
  type        = string
  default     = "t3.medium"
}

variable "jenkins_repo_url" {
  description = "Git repository the pipeline job builds (public, so Jenkins needs no Git credential)."
  type        = string
  default     = "https://github.com/MouadRB/parcelpilot.git"
}

variable "jenkins_allowed_cidrs" {
  description = "Extra networks allowed to reach Jenkins on port 8080. The caller's public IP and the GitHub webhook ranges are always added."
  type        = list(string)
  default     = []
}

# ---- Incident recording (Part 9) ----
variable "node_cpu_alarm_threshold" {
  description = "Average CPU (%) of the worker nodes above which the CloudWatch alarm records an incident"
  type        = number
  default     = 75
  validation {
    condition     = var.node_cpu_alarm_threshold > 0 && var.node_cpu_alarm_threshold < 100
    error_message = "a percentage between 0 and 100"
  }
}
