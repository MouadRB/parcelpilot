# DynamoDB tables (on-demand: no cost while idle).

# shopping carts of the cart-service: one item per customer, key id = customer id
resource "aws_dynamodb_table" "carts" {
  name         = "${var.project}-carts"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }
}

# incidents written by the remediation Lambda (Part 9): key id = incident id
resource "aws_dynamodb_table" "incidents" {
  name         = "${var.project}-incidents"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }
}
