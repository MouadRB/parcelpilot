"""Integration test with real boto3 clients against moto's AWS emulation (S3 conditional writes, DynamoDB
conditions, request validation). Skipped when moto is not installed:

    python3 -m venv .venv && .venv/bin/pip install -r lambda/requirements-dev.txt
    .venv/bin/python -m unittest discover -s lambda/tests -v
"""

import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "incident_recorder"))

try:
    import boto3
    from moto import mock_aws
except ImportError:  # plain python3: only the fake-based tests run
    mock_aws = None

import handler  # noqa: E402
from test_handler import alarm_message, sns_event  # noqa: E402

TABLE, BUCKET = "parcelpilot-incidents", "parcelpilot-incidents-123456789012"


@unittest.skipIf(mock_aws is None, "moto not installed (pip install -r lambda/requirements-dev.txt)")
class WithMotoTest(unittest.TestCase):
    def setUp(self):
        os.environ.update(AWS_DEFAULT_REGION="us-east-1", AWS_ACCESS_KEY_ID="testing", AWS_SECRET_ACCESS_KEY="testing",
                          INCIDENTS_TABLE=TABLE, INCIDENTS_BUCKET=BUCKET)
        self.mock = mock_aws()
        self.mock.start()
        self.addCleanup(self.mock.stop)
        # same table schema as terraform/dynamodb.tf
        boto3.client("dynamodb").create_table(TableName=TABLE, BillingMode="PAY_PER_REQUEST",
                                              AttributeDefinitions=[{"AttributeName": "id", "AttributeType": "S"}],
                                              KeySchema=[{"AttributeName": "id", "KeyType": "HASH"}])
        boto3.client("s3").create_bucket(Bucket=BUCKET)
        handler._clients.clear()  # real boto3 clients, created by the handler itself

    def test_alarm_recorded_once_with_real_clients(self):
        first = handler.lambda_handler(sns_event(alarm_message(), message_id="a"))
        again = handler.lambda_handler(sns_event(alarm_message(), message_id="b"))

        self.assertEqual(len(first["recorded"]), 1)
        self.assertEqual(again["duplicates"], first["recorded"])
        items = boto3.client("dynamodb").scan(TableName=TABLE)["Items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["metric"]["M"]["threshold"], {"N": "75.0"})
        objects = boto3.client("s3").list_objects_v2(Bucket=BUCKET)["Contents"]
        self.assertEqual([o["Key"] for o in objects], [items[0]["s3Key"]["S"]])
        body = boto3.client("s3").get_object(Bucket=BUCKET, Key=objects[0]["Key"])["Body"].read()
        self.assertEqual(json.loads(body)["incident"]["id"], first["recorded"][0])


if __name__ == "__main__":
    unittest.main()
