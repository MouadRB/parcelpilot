# Container registry: one private ECR repository per image (parcelpilot/<name>), the names the
# EKS overlay (k8s/overlays/eks) and the Jenkins pipeline use.
resource "aws_ecr_repository" "app" {
  for_each             = var.ecr_repositories
  name                 = "${var.project}/${each.key}"
  image_tag_mutability = "MUTABLE"
  force_delete         = true # terraform destroy also deletes the images (lab: nothing must remain)

  image_scanning_configuration {
    scan_on_push = true # free basic scan, in addition to Trivy in the pipeline
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
}

# keep the last 10 images per repository (storage cost)
resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "keep the last 10 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 10 }
      action       = { type = "expire" }
    }]
  })
}
