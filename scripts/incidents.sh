#!/usr/bin/env bash
# Incident recording chain (Part 9): CloudWatch alarm -> SNS -> Lambda -> DynamoDB + S3.
#   ./scripts/incidents.sh force          forced test: set the alarm to ALARM, wait for the incident
#   ./scripts/incidents.sh stress         real test: CPU load on both nodes, wait for the alarm and the incident
#   ./scripts/incidents.sh stress-stop    stop the load before its 12-minute deadline
#   ./scripts/incidents.sh show           incidents in DynamoDB and reports in S3
#   ./scripts/incidents.sh report [ID]    one S3 JSON report (the latest by default)
#   ./scripts/incidents.sh history        state changes of the alarm
#   ./scripts/incidents.sh logs           Lambda logs of the last hour
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_REGION=${AWS_REGION:-us-east-1} AWS_PAGER=""
ALARM=parcelpilot-node-cpu-high
TABLE=parcelpilot-incidents
FUNCTION=parcelpilot-incident-recorder
BUCKET="parcelpilot-incidents-$(aws sts get-caller-identity --query Account --output text)"
ok()   { printf '   \033[32m✔\033[0m %s\n' "$*"; }
info() { printf '   %s\n' "$*"; }
die()  { printf '   \033[31m✘\033[0m %s\n' "$*" >&2; exit 1; }

alarm_state() { aws cloudwatch describe-alarms --alarm-names "$ALARM" --query 'MetricAlarms[0].StateValue' --output text; }
count()       { aws dynamodb scan --table-name "$TABLE" --select COUNT --query Count --output text; }
cpu_now() {   # average CPU of the node group over the last 3 one-minute points
  local asg
  asg=$(aws cloudwatch describe-alarms --alarm-names "$ALARM" --query 'MetricAlarms[0].Dimensions[0].Value' --output text)
  aws cloudwatch get-metric-statistics --namespace AWS/EC2 --metric-name CPUUtilization \
    --dimensions "Name=AutoScalingGroupName,Value=$asg" --statistics Average --period 60 \
    --start-time "$(date -u -d '-6 min' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" \
    --query 'sort_by(Datapoints,&Timestamp)[-3:].Average' --output text | xargs printf '%.0f%% '
}
wait_incident() { # wait_incident BEFORE_COUNT TIMEOUT_SECONDS
  local deadline=$((SECONDS + $2))
  until (($(count) > $1)); do
    ((SECONDS < deadline)) || die "no new incident after $2 s: ./scripts/incidents.sh logs"
    sleep 5
  done
  ok "new incident recorded ($(count) in $TABLE)"
  show
}
show() {
  printf '\033[1m== DynamoDB %s ==\033[0m\n' "$TABLE"
  aws dynamodb scan --table-name "$TABLE" --output json |
    jq -r '.Items | sort_by(.stateChangeTime.S) | .[] | "   \(.id.S)  \(.stateChangeTime.S)  \(.status.S)  \(.reason.S // "" | .[0:90])"'
  printf '\033[1m== S3 s3://%s/incidents/ ==\033[0m\n' "$BUCKET"
  aws s3 ls "s3://$BUCKET/incidents/" --recursive | sed 's/^/   /'
}

case "${1:-show}" in
  force)
    [[ "$(alarm_state)" != ALARM ]] || { aws cloudwatch set-alarm-state --alarm-name "$ALARM" --state-value OK --state-reason "reset before a forced test"; sleep 5; }
    before=$(count)
    aws cloudwatch set-alarm-state --alarm-name "$ALARM" --state-value ALARM \
      --state-reason "Forced test of the incident chain (scripts/incidents.sh force)"
    ok "alarm $ALARM forced to ALARM (CloudWatch sets it back from the real metric within a minute)"
    wait_incident "$before" 90 ;;
  stress)
    before=$(count)
    kubectl apply -f k8s/tests/cpu-stress.yaml >/dev/null
    kubectl -n load-test wait --for=condition=Ready pod -l app=cpu-stress --timeout=120s >/dev/null
    ok "CPU load running on $(kubectl -n load-test get pods -l app=cpu-stress -o jsonpath='{.items[*].spec.nodeName}' | wc -w) nodes (stops by itself after 12 minutes)"
    deadline=$((SECONDS + 900))
    until [[ "$(alarm_state)" == ALARM ]]; do
      ((SECONDS < deadline)) || die "alarm still $(alarm_state) after 15 minutes"
      info "$(date +%T) alarm $(alarm_state), node CPU (1-min averages): $(cpu_now)"
      sleep 30
    done
    ok "$(date +%T) alarm $ALARM in ALARM"
    wait_incident "$before" 120
    info "stop the load now: ./scripts/incidents.sh stress-stop (the alarm returns to OK about 3 minutes later)" ;;
  stress-stop) kubectl delete namespace load-test --ignore-not-found --wait=false >/dev/null; ok "CPU load stopped" ;;
  show) show ;;
  report)
    key=$(aws s3 ls "s3://$BUCKET/incidents/" --recursive | sort | awk -v id="${2:-}" 'id == "" || index($4, id) {k=$4} END {print k}')
    [[ -n "$key" ]] || die "no report"
    aws s3 cp "s3://$BUCKET/$key" - | jq . ;;
  history)
    aws cloudwatch describe-alarm-history --alarm-name "$ALARM" --history-item-type StateUpdate --max-items 10 \
      --query 'AlarmHistoryItems[].[Timestamp,HistorySummary]' --output text | sed 's/^/   /' ;;
  logs) aws logs tail "/aws/lambda/$FUNCTION" --since "${2:-1h}" --format short ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
