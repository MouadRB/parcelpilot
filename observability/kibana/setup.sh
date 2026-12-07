#!/bin/sh
# One-shot Kibana bootstrap: data view + saved searches for the required queries.
set -eu
KIBANA="${KIBANA_URL:-http://kibana:5601}"
H_JSON="Content-Type: application/json"
H_XSRF="kbn-xsrf: setup"

echo "Waiting for Kibana at $KIBANA ..."
until curl -fs "$KIBANA/api/status" | grep -q '"level":"available"'; do sleep 5; done

echo "Creating data view ecommerce-logs-*"
curl -fsS -X POST "$KIBANA/api/data_views/data_view" -H "$H_JSON" -H "$H_XSRF" -d '{
  "override": true,
  "data_view": { "id": "ecommerce-logs", "title": "ecommerce-logs-*", "name": "E-commerce logs", "timeFieldName": "@timestamp" }
}' > /dev/null
curl -fsS -X POST "$KIBANA/api/data_views/default" -H "$H_JSON" -H "$H_XSRF" \
  -d '{ "data_view_id": "ecommerce-logs", "force": true }' > /dev/null

saved_search() {
  # $1 id, $2 title, $3 KQL query
  query=$(printf '%s' "$3" | sed 's/"/\\\\\\"/g')
  curl -fsS -X POST "$KIBANA/api/saved_objects/search/$1?overwrite=true" -H "$H_JSON" -H "$H_XSRF" -d "{
    \"attributes\": {
      \"title\": \"$2\",
      \"columns\": [\"service\", \"level\", \"eventType\", \"message\", \"correlationId\", \"orderId\"],
      \"sort\": [[\"@timestamp\", \"desc\"]],
      \"kibanaSavedObjectMeta\": {
        \"searchSourceJSON\": \"{\\\"query\\\":{\\\"query\\\":\\\"$query\\\",\\\"language\\\":\\\"kuery\\\"},\\\"filter\\\":[],\\\"indexRefName\\\":\\\"kibanaSavedObjectMeta.searchSourceJSON.index\\\"}\"
      }
    },
    \"references\": [{ \"name\": \"kibanaSavedObjectMeta.searchSourceJSON.index\", \"type\": \"index-pattern\", \"id\": \"ecommerce-logs\" }]
  }" > /dev/null
  echo "  saved search: $2"
}

echo "Creating saved searches"
saved_search errors "Errors (level ERROR)" 'level : "ERROR"'
saved_search warnings-errors "Warnings and errors" 'level : ("WARN" or "ERROR")'
saved_search order-lifecycle "Order lifecycle events" 'eventType : order.*'
saved_search resilience "Resilience events (circuit breaker, retries, fallbacks)" 'eventType : (circuit_breaker.* or fallback.* or http.client.retry or rate_limit.exceeded)'
saved_search messaging "RabbitMQ messaging" 'eventType : message.*'
saved_search alerts "Prometheus alerts received" 'eventType : alert.received'
echo "Kibana is ready: $KIBANA/app/discover"
