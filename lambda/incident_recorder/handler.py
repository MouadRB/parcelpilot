"""Incident recorder (Part 9): CloudWatch alarm -> SNS -> this Lambda -> DynamoDB + S3.

Every transition of an alarm into the ALARM state becomes one incident:
  * a JSON report in S3:  s3://$INCIDENTS_BUCKET/incidents/YYYY/MM/DD/<incident id>.json  (full alarm message)
  * an item in DynamoDB:  $INCIDENTS_TABLE, key id = <incident id>                         (queryable summary)
Transitions to OK or INSUFFICIENT_DATA are only logged (the alarm history keeps them).

Exactly once: SNS delivers at least once and Lambda retries failed invocations, so the incident id is derived
from the alarm ARN and the time of the state change (the same transition always gets the same id), and both
writes are conditional: the S3 object is written only if absent (If-None-Match: *) and the DynamoDB item only
if its id is new. A retry after a partial failure completes the missing write; a duplicate changes nothing.

Runs as LabRole (the Learner Lab allows no other role). Configuration: INCIDENTS_TABLE, INCIDENTS_BUCKET.
"""

from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

_clients: dict[str, Any] = {}


def _client(name: str) -> Any:
    """boto3 client, created once per Lambda container (boto3 is part of the Lambda Python runtime)."""
    if name not in _clients:
        import boto3

        _clients[name] = boto3.client(name)
    return _clients[name]


def log(event: str, **fields: Any) -> None:
    """One JSON line per event: searchable with CloudWatch Logs Insights."""
    print(json.dumps({"event": event, **fields}, default=str))


# ---------------------------------------------------------------------------------------------------------
# alarm message -> incident
# ---------------------------------------------------------------------------------------------------------
def parse_time(value: str) -> datetime:
    """CloudWatch writes '2026-12-08T18:03:00.000+0000'."""
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%f%z").astimezone(timezone.utc)


def incident_id(alarm: dict[str, Any]) -> str:
    changed = parse_time(alarm["StateChangeTime"])
    digest = hashlib.sha256(f'{alarm["AlarmArn"]}|{alarm["StateChangeTime"]}'.encode()).hexdigest()[:8]
    return f"INC-{changed:%Y%m%dT%H%M%SZ}-{digest}"


def build_incident(alarm: dict[str, Any], message_id: str, now: datetime) -> dict[str, Any]:
    trigger = alarm.get("Trigger") or {}
    changed = parse_time(alarm["StateChangeTime"])
    iid = incident_id(alarm)
    return {
        "id": iid,
        "status": "OPEN",
        "alarmName": alarm["AlarmName"],
        "alarmArn": alarm["AlarmArn"],
        "description": alarm.get("AlarmDescription") or "",
        "state": alarm["NewStateValue"],
        "previousState": alarm.get("OldStateValue") or "",
        "reason": alarm.get("NewStateReason") or "",
        "stateChangeTime": changed.isoformat(),
        "recordedAt": now.isoformat(),
        "accountId": alarm.get("AWSAccountId") or "",
        "region": alarm.get("Region") or "",
        "metric": {
            "namespace": trigger.get("Namespace") or "",
            "name": trigger.get("MetricName") or "",
            "statistic": trigger.get("Statistic") or trigger.get("StatisticType") or "",
            "dimensions": {d["name"]: d["value"] for d in trigger.get("Dimensions") or []},
            "periodSeconds": trigger.get("Period"),
            "evaluationPeriods": trigger.get("EvaluationPeriods"),
            "comparison": trigger.get("ComparisonOperator") or "",
            "threshold": trigger.get("Threshold"),
        },
        "snsMessageId": message_id,
        "s3Key": f"incidents/{changed:%Y/%m/%d}/{iid}.json",
    }


# ---------------------------------------------------------------------------------------------------------
# DynamoDB attribute values (low-level client, no boto3.dynamodb dependency)
# ---------------------------------------------------------------------------------------------------------
def to_attribute(value: Any) -> dict[str, Any]:
    if value is None:
        return {"NULL": True}
    if isinstance(value, bool):
        return {"BOOL": value}
    if isinstance(value, (int, float, Decimal)):
        return {"N": str(Decimal(str(value)))}
    if isinstance(value, str):
        return {"S": value} if value else {"NULL": True}  # DynamoDB keys refuse empty strings
    if isinstance(value, dict):
        return {"M": {k: to_attribute(v) for k, v in value.items()}}
    if isinstance(value, (list, tuple)):
        return {"L": [to_attribute(v) for v in value]}
    raise TypeError(f"unsupported type {type(value).__name__}")


def error_code(error: Exception) -> str:
    return getattr(error, "response", {}).get("Error", {}).get("Code", "")


# ---------------------------------------------------------------------------------------------------------
# writes
# ---------------------------------------------------------------------------------------------------------
def archive(incident: dict[str, Any], alarm: dict[str, Any], bucket: str) -> bool:
    """JSON report in S3. False if this incident was already archived."""
    report = {"incident": incident, "alarm": alarm}
    try:
        _client("s3").put_object(
            Bucket=bucket,
            Key=incident["s3Key"],
            Body=json.dumps(report, indent=2, default=str).encode(),
            ContentType="application/json",
            IfNoneMatch="*",
        )
        return True
    except Exception as error:  # botocore ClientError
        if error_code(error) == "PreconditionFailed":
            return False
        raise


def store(incident: dict[str, Any], table: str) -> bool:
    """Summary item in DynamoDB. False if this incident is already stored."""
    try:
        _client("dynamodb").put_item(
            TableName=table,
            Item={k: to_attribute(v) for k, v in incident.items()},
            ConditionExpression="attribute_not_exists(id)",
        )
        return True
    except Exception as error:
        if error_code(error) == "ConditionalCheckFailedException":
            return False
        raise


# ---------------------------------------------------------------------------------------------------------
# entry point
# ---------------------------------------------------------------------------------------------------------
def lambda_handler(event: dict[str, Any], context: Any = None, now: datetime | None = None) -> dict[str, list[str]]:
    table = os.environ["INCIDENTS_TABLE"]
    bucket = os.environ["INCIDENTS_BUCKET"]
    result: dict[str, list[str]] = {"recorded": [], "duplicates": [], "ignored": []}

    for record in event.get("Records", []):
        sns = record.get("Sns") or {}
        message_id = sns.get("MessageId", "")
        try:
            alarm = json.loads(sns.get("Message", ""))
            state = alarm["NewStateValue"]
            alarm["AlarmArn"], alarm["StateChangeTime"]  # required fields
        except (ValueError, TypeError, KeyError):
            log("ignored", reason="not a CloudWatch alarm message", snsMessageId=message_id)
            result["ignored"].append(message_id)
            continue

        if state != "ALARM":
            log("state-change", alarm=alarm.get("AlarmName"), state=state, previous=alarm.get("OldStateValue"),
                reason=alarm.get("NewStateReason"))
            result["ignored"].append(message_id)
            continue

        incident = build_incident(alarm, message_id, now or datetime.now(timezone.utc))
        archived = archive(incident, alarm, bucket)  # first: a failure here leaves no item without its report
        stored = store(incident, table)
        if stored:
            result["recorded"].append(incident["id"])
            log("incident-recorded", id=incident["id"], alarm=incident["alarmName"], reason=incident["reason"],
                s3=f's3://{bucket}/{incident["s3Key"]}', table=table, archivedNow=archived)
        else:
            result["duplicates"].append(incident["id"])
            log("duplicate-delivery", id=incident["id"], alarm=incident["alarmName"], snsMessageId=message_id)

    return result
