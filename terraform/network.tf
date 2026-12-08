# Network: one VPC, two public subnets in two AZs, an internet gateway, no NAT gateway.
# A NAT gateway costs ~$0.045/h + data; public subnets let nodes pull images and reach AWS APIs
# directly. Security comes from security groups (EKS-managed), not from private subnets.

resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true # required by EKS (node registration, private endpoint)
  enable_dns_hostnames = true
  tags                 = { Name = "${var.project}-vpc" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${var.project}-igw" }
}

resource "aws_subnet" "public" {
  count                   = length(var.availability_zones)
  vpc_id                  = aws_vpc.main.id
  availability_zone       = var.availability_zones[count.index]
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index + 1) # 10.0.1.0/24, 10.0.2.0/24
  map_public_ip_on_launch = true                                         # nodes get a public IP (no NAT)
  tags = {
    Name                                       = "${var.project}-public-${var.availability_zones[count.index]}"
    "kubernetes.io/role/elb"                   = "1"      # internet-facing load balancers go here
    "kubernetes.io/cluster/eks-${var.project}" = "shared" # subnets usable by this cluster
  }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
  tags = { Name = "${var.project}-public" }
}

resource "aws_route_table_association" "public" {
  count          = length(aws_subnet.public)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}
