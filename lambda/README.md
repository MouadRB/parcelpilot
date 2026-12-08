# Incident recorder Lambda (Part 9)

```
CloudWatch alarm parcelpilot-node-cpu-high   (AWS/EC2 CPUUtilization, node group average > 75% for 3 min)
   -> SNS topic parcelpilot-alarms
      -> Lambda parcelpilot-incident-recorder (Python 3.13, arm64, LabRole)
         -> S3       s3://parcelpilot-incidents-<account>/incidents/YYYY/MM/DD/<id>.json   (full report)
         -> DynamoDB parcelpilot-incidents, key id                                      (summary)
```

- `incident_recorder/handler.py`: the function. Only transitions **into ALARM** create an incident;
  OK and INSUFFICIENT_DATA are logged. The incident id comes from the alarm ARN and the state-change time,
  and both writes are conditional (S3 `If-None-Match: *`, DynamoDB `attribute_not_exists(id)`): an SNS
  redelivery or a Lambda retry never creates a second incident, and a retry after a partial failure
  completes it.
- Infrastructure: `terraform/serverless.tf`. The S3 bucket comes from `scripts/bootstrap-state.sh` (the
  Learner Lab blocks Terraform's S3 bucket resource) and is kept between sessions.

Tests (no AWS account needed):

```bash
python3 -m unittest discover -s lambda/tests -v                  # in-memory fakes, no dependency
python3 -m venv .venv && .venv/bin/pip install -r lambda/requirements-dev.txt
.venv/bin/python -m unittest discover -s lambda/tests -v         # + real boto3 against moto
```

On AWS: `./scripts/incidents.sh force` (forced alarm), `./scripts/incidents.sh stress` (real CPU load on
the nodes), then `show`, `report`, `history`, `logs`.
