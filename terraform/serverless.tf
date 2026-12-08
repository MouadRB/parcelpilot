# Serverless incident recording (Part 9):
#   CloudWatch alarm (EKS node CPU > 75%) -> SNS topic -> Lambda (Python, LabRole) -> DynamoDB item + S3 JSON report
# The S3 archive bucket parcelpilot-incidents-<account> is created by scripts/bootstrap-state.sh (the Learner Lab
# denies a permission Terraform's aws_s3_bucket needs) and is kept between sessions: it is the long-term archive.

locals {
  incidents_bucket = "${var.project}-incidents-${data.aws_caller_identity.current.account_id}"
  recorder_name    = "${var.project}-incident-recorder"
}

# ---- alarm -------------------------------------------------------------------------------------------------
resource "aws_sns_topic" "alarms" {
  name = "${var.project}-alarms"
  # no KMS encryption: CloudWatch cannot publish to a topic encrypted with the AWS-managed key, and a
  # customer-managed key costs 1 USD/month; the messages contain alarm metadata only
}

resource "aws_cloudwatch_metric_alarm" "node_cpu_high" {
  alarm_name        = "${var.project}-node-cpu-high"
  alarm_description = "Average CPU of the EKS worker nodes above ${var.node_cpu_alarm_threshold}% for 3 minutes"
  namespace         = "AWS/EC2"
  metric_name       = "CPUUtilization"
  dimensions = {
    # EC2 publishes CPU per Auto Scaling group: the average over every node of the managed node group
    AutoScalingGroupName = aws_eks_node_group.workers.resources[0].autoscaling_groups[0].name
  }
  statistic           = "Average"
  period              = 60 # 1-minute points: detailed monitoring is enabled in the launch template
  evaluation_periods  = 3
  datapoints_to_alarm = 3 # 3 consecutive minutes: a short spike is not an incident
  comparison_operator = "GreaterThanThreshold"
  threshold           = var.node_cpu_alarm_threshold
  treat_missing_data  = "missing" # nodes replaced during an update keep the current state

  alarm_actions = [aws_sns_topic.alarms.arn]
  ok_actions    = [aws_sns_topic.alarms.arn] # the recovery is logged by the Lambda too
}

# ---- Lambda --------------------------------------------------------------------------------------------------
data "archive_file" "incident_recorder" {
  type        = "zip"
  source_file = "${path.module}/../lambda/incident_recorder/handler.py"
  output_path = "${path.module}/.build/incident-recorder.zip"
}

# created before the function so Terraform owns it (retention, deleted with the stack)
resource "aws_cloudwatch_log_group" "incident_recorder" {
  name              = "/aws/lambda/${local.recorder_name}"
  retention_in_days = 7
}

resource "aws_lambda_function" "incident_recorder" {
  function_name    = local.recorder_name
  description      = "Records CloudWatch alarms as incidents in DynamoDB and S3"
  role             = data.aws_iam_role.lab_role.arn # the Learner Lab allows no other role
  runtime          = "python3.13"
  architectures    = ["arm64"] # pure Python: Graviton is cheaper for the same code
  handler          = "handler.lambda_handler"
  filename         = data.archive_file.incident_recorder.output_path
  source_code_hash = data.archive_file.incident_recorder.output_base64sha256
  memory_size      = 128
  timeout          = 30

  environment {
    variables = {
      INCIDENTS_TABLE  = aws_dynamodb_table.incidents.name
      INCIDENTS_BUCKET = local.incidents_bucket
    }
  }

  depends_on = [aws_cloudwatch_log_group.incident_recorder]
}

# asynchronous invocations (SNS): 2 retries, then the event is dropped and the error stays in the logs
resource "aws_lambda_function_event_invoke_config" "incident_recorder" {
  function_name                = aws_lambda_function.incident_recorder.function_name
  maximum_retry_attempts       = 2
  maximum_event_age_in_seconds = 3600
}

resource "aws_lambda_permission" "sns_invoke" {
  statement_id  = "AllowInvokeFromAlarmTopic"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.incident_recorder.function_name
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.alarms.arn # only this topic may invoke the function
}

resource "aws_sns_topic_subscription" "incident_recorder" {
  topic_arn  = aws_sns_topic.alarms.arn
  protocol   = "lambda"
  endpoint   = aws_lambda_function.incident_recorder.arn
  depends_on = [aws_lambda_permission.sns_invoke]
}
