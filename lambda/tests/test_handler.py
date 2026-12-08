"""Unit tests of the incident recorder with in-memory S3 and DynamoDB fakes (no AWS, no dependency).

    python3 -m unittest discover -s lambda/tests -v
"""

import json
import os
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "incident_recorder"))
import handler  # noqa: E402

NOW = datetime(2026, 12, 8, 18, 5, tzinfo=timezone.utc)


class ClientError(Exception):
    """Same shape as botocore.exceptions.ClientError."""

    def __init__(self, code):
        super().__init__(code)
        self.response = {"Error": {"Code": code}}


class FakeS3:
    def __init__(self):
        self.objects, self.fail_next = {}, None

    def put_object(self, Bucket, Key, Body, ContentType, IfNoneMatch):
        if self.fail_next:
            error, self.fail_next = self.fail_next, None
            raise error
        assert IfNoneMatch == "*"
        if (Bucket, Key) in self.objects:
            raise ClientError("PreconditionFailed")
        self.objects[(Bucket, Key)] = json.loads(Body)


class FakeDynamoDB:
    def __init__(self):
        self.items, self.fail_next = {}, None

    def put_item(self, TableName, Item, ConditionExpression):
        if self.fail_next:
            error, self.fail_next = self.fail_next, None
            raise error
        assert ConditionExpression == "attribute_not_exists(id)"
        key = (TableName, Item["id"]["S"])
        if key in self.items:
            raise ClientError("ConditionalCheckFailedException")
        self.items[key] = Item


def alarm_message(state="ALARM", changed="2026-12-08T18:03:00.000+0000", **extra):
    return {
        "AlarmName": "parcelpilot-node-cpu-high",
        "AlarmDescription": "Average CPU of the EKS worker nodes above 75% for 3 minutes",
        "AWSAccountId": "123456789012",
        "NewStateValue": state,
        "OldStateValue": "OK" if state == "ALARM" else "ALARM",
        "NewStateReason": "Threshold Crossed: 3 out of the last 3 datapoints [91.2 (08/12/26 18:02:00)] were greater than the threshold (75.0)",
        "StateChangeTime": changed,
        "Region": "US East (N. Virginia)",
        "AlarmArn": "arn:aws:cloudwatch:us-east-1:123456789012:alarm:parcelpilot-node-cpu-high",
        "Trigger": {
            "MetricName": "CPUUtilization", "Namespace": "AWS/EC2", "StatisticType": "Statistic", "Statistic": "AVERAGE",
            "Dimensions": [{"value": "eks-workers-abc", "name": "AutoScalingGroupName"}],
            "Period": 60, "EvaluationPeriods": 3, "DatapointsToAlarm": 3,
            "ComparisonOperator": "GreaterThanThreshold", "Threshold": 75.0,
        },
        **extra,
    }


def sns_event(*messages, message_id="msg-1"):
    return {"Records": [
        {"EventSource": "aws:sns", "Sns": {"MessageId": f"{message_id}-{i}",
                                           "Message": m if isinstance(m, str) else json.dumps(m)}}
        for i, m in enumerate(messages)
    ]}


class IncidentRecorderTest(unittest.TestCase):
    def setUp(self):
        os.environ.update(INCIDENTS_TABLE="parcelpilot-incidents", INCIDENTS_BUCKET="parcelpilot-incidents-123")
        self.s3, self.ddb = FakeS3(), FakeDynamoDB()
        handler._clients.clear()
        handler._clients.update(s3=self.s3, dynamodb=self.ddb)

    def run_handler(self, event):
        return handler.lambda_handler(event, None, now=NOW)

    def test_alarm_creates_one_item_and_one_report(self):
        result = self.run_handler(sns_event(alarm_message()))

        self.assertEqual(len(result["recorded"]), 1)
        iid = result["recorded"][0]
        self.assertRegex(iid, r"^INC-20261208T180300Z-[0-9a-f]{8}$")
        item = self.ddb.items[("parcelpilot-incidents", iid)]
        self.assertEqual(item["status"], {"S": "OPEN"})
        self.assertEqual(item["state"], {"S": "ALARM"})
        self.assertEqual(item["metric"]["M"]["threshold"], {"N": "75.0"})
        self.assertEqual(item["metric"]["M"]["dimensions"]["M"]["AutoScalingGroupName"], {"S": "eks-workers-abc"})
        self.assertEqual(item["stateChangeTime"], {"S": "2026-12-08T18:03:00+00:00"})
        key = f"incidents/2026/12/08/{iid}.json"
        self.assertEqual(item["s3Key"], {"S": key})
        report = self.s3.objects[("parcelpilot-incidents-123", key)]
        self.assertEqual(report["incident"]["id"], iid)
        self.assertEqual(report["alarm"]["Trigger"]["MetricName"], "CPUUtilization")  # full message kept

    def test_duplicate_delivery_changes_nothing(self):
        first = self.run_handler(sns_event(alarm_message(), message_id="a"))
        second = self.run_handler(sns_event(alarm_message(), message_id="b"))  # SNS redelivery

        self.assertEqual(second["recorded"], [])
        self.assertEqual(second["duplicates"], first["recorded"])
        self.assertEqual(len(self.ddb.items), 1)
        self.assertEqual(len(self.s3.objects), 1)

    def test_retry_after_dynamodb_failure_completes_the_incident(self):
        self.ddb.fail_next = ClientError("ProvisionedThroughputExceededException")
        with self.assertRaises(ClientError):  # Lambda reports the failure, SNS/Lambda retries
            self.run_handler(sns_event(alarm_message()))
        self.assertEqual((len(self.s3.objects), len(self.ddb.items)), (1, 0))

        result = self.run_handler(sns_event(alarm_message()))  # the retry

        self.assertEqual(len(result["recorded"]), 1)
        self.assertEqual((len(self.s3.objects), len(self.ddb.items)), (1, 1))

    def test_s3_failure_writes_nothing(self):
        self.s3.fail_next = ClientError("AccessDenied")
        with self.assertRaises(ClientError):
            self.run_handler(sns_event(alarm_message()))
        self.assertEqual((len(self.s3.objects), len(self.ddb.items)), (0, 0))

    def test_each_alarm_transition_is_a_new_incident(self):
        result = self.run_handler(sns_event(alarm_message(changed="2026-12-08T18:03:00.000+0000"),
                                            alarm_message(changed="2026-12-08T19:10:00.000+0000")))
        self.assertEqual(len(result["recorded"]), 2)
        self.assertEqual(len(set(result["recorded"])), 2)

    def test_ok_and_insufficient_data_are_only_logged(self):
        result = self.run_handler(sns_event(alarm_message(state="OK"), alarm_message(state="INSUFFICIENT_DATA")))
        self.assertEqual(len(result["ignored"]), 2)
        self.assertEqual((len(self.s3.objects), len(self.ddb.items)), (0, 0))

    def test_non_alarm_messages_are_ignored(self):
        result = self.run_handler(sns_event("plain text from an SNS test publish", {"hello": "world"}))
        self.assertEqual(len(result["ignored"]), 2)
        self.assertEqual(result["recorded"], [])

    def test_forced_alarm_without_trigger_details(self):
        # set-alarm-state produces a normal message; a minimal one must still be recorded
        message = alarm_message()
        del message["Trigger"], message["AlarmDescription"]
        result = self.run_handler(sns_event(message))
        self.assertEqual(len(result["recorded"]), 1)
        item = self.ddb.items[("parcelpilot-incidents", result["recorded"][0])]
        self.assertEqual(item["description"], {"NULL": True})
        self.assertEqual(item["metric"]["M"]["threshold"], {"NULL": True})


if __name__ == "__main__":
    unittest.main()
