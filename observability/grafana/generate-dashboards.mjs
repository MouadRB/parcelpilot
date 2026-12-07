// Generates the 4 Grafana dashboards required by Phase 6 - Feature 4, plus the
// Phase 7 Kubernetes dashboard (pods, load balancing, autoscaling).
// Usage: node observability/grafana/generate-dashboards.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'dashboards');
const DS = { type: 'prometheus', uid: 'prometheus' };

let nextId = 1;
// refIds (A, B, ...) are assigned per panel
const target = (expr, legendFormat = '', extra = {}) => ({ datasource: DS, expr, legendFormat, ...extra });

function panel(type, title, gridPos, targets, { unit, min, mappings, thresholds, options = {}, description, decimals, max } = {}) {
  return {
    id: nextId++,
    type,
    title,
    description,
    gridPos,
    datasource: DS,
    targets: targets.map((t, i) => ({ ...t, refId: String.fromCharCode(65 + i) })),
    fieldConfig: {
      defaults: {
        ...(unit ? { unit } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(decimals !== undefined ? { decimals } : {}),
        ...(mappings ? { mappings } : {}),
        thresholds: thresholds ?? { mode: 'absolute', steps: [{ color: 'green', value: null }] },
        color: { mode: thresholds || mappings ? 'thresholds' : 'palette-classic' },
      },
      overrides: [],
    },
    options,
  };
}

const row = (title, y) => ({ id: nextId++, type: 'row', title, collapsed: false, gridPos: { x: 0, y, w: 24, h: 1 }, panels: [] });
const stat = (title, gridPos, targets, opts = {}) =>
  panel('stat', title, gridPos, targets, {
    ...opts,
    options: { reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false }, colorMode: 'value', graphMode: 'area', textMode: 'auto', ...opts.options },
  });
const timeseries = (title, gridPos, targets, opts = {}) =>
  panel('timeseries', title, gridPos, targets, {
    ...opts,
    options: { legend: { displayMode: 'list', placement: 'bottom', showLegend: true }, tooltip: { mode: 'multi', sort: 'desc' }, ...opts.options },
  });
const instant = (expr, legendFormat) => target(expr, legendFormat, { instant: true, range: false });

const CIRCUIT_MAPPINGS = [
  {
    type: 'value',
    options: {
      0: { text: 'CLOSED', color: 'green', index: 0 },
      1: { text: 'OPEN', color: 'red', index: 1 },
      2: { text: 'HALF-OPEN', color: 'yellow', index: 2 },
    },
  },
];
const UPDOWN_MAPPINGS = [
  { type: 'value', options: { 0: { text: 'DOWN', color: 'red', index: 0 }, 1: { text: 'UP', color: 'green', index: 1 } } },
];
const errorThresholds = { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 1 }, { color: 'red', value: 5 }] };

function dashboard(uid, title, description, panels, tags) {
  return {
    uid,
    title,
    description,
    tags: ['ecommerce', ...tags],
    timezone: 'browser',
    editable: true,
    graphTooltip: 1,
    refresh: '10s',
    schemaVersion: 39,
    version: 1,
    time: { from: 'now-30m', to: 'now' },
    templating: { list: [] },
    annotations: { list: [] },
    panels,
  };
}

const ERROR_RATE_BY_SERVICE =
  '100 * (sum by (service) (rate(http_requests_total{status=~"5.."}[5m])) or sum by (service) (rate(http_requests_total[5m])) * 0) / sum by (service) (rate(http_requests_total[5m]))';

// ------------------------------------------------------------ 1. System overview
const overview = dashboard(
  'ecommerce-overview',
  '1 - System Overview',
  'Request rate, error rate, response time and health of all services',
  [
    stat('Requests / second (all services)', { x: 0, y: 0, w: 6, h: 5 }, [target('sum(rate(http_requests_total[1m]))')], { unit: 'reqps', decimals: 2 }),
    stat('Error rate (5xx)', { x: 6, y: 0, w: 6, h: 5 }, [
      target('100 * sum(rate(http_requests_total{status=~"5.."}[5m])) / clamp_min(sum(rate(http_requests_total[5m])), 1e-9)'),
    ], { unit: 'percent', decimals: 2, thresholds: errorThresholds }),
    stat('Average response time', { x: 12, y: 0, w: 6, h: 5 }, [
      target('sum(rate(http_request_duration_seconds_sum[5m])) / clamp_min(sum(rate(http_request_duration_seconds_count[5m])), 1e-9)'),
    ], { unit: 's', decimals: 3, thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 0.5 }, { color: 'red', value: 1 }] } }),
    stat('Healthy services', { x: 18, y: 0, w: 6, h: 5 }, [target('sum(probe_success{job="service-health"})'), target('count(probe_success{job="service-health"})')], {
      options: { textMode: 'value_and_name', graphMode: 'none' },
    }),
    stat('Active services health (/health probe)', { x: 0, y: 5, w: 24, h: 4 }, [target('probe_success{job="service-health"}', '{{service}}')], {
      mappings: UPDOWN_MAPPINGS,
      thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'green', value: 1 }] },
      options: { textMode: 'value_and_name', graphMode: 'none', colorMode: 'background' },
    }),
    timeseries('Requests / second per service', { x: 0, y: 9, w: 12, h: 8 }, [target('sum by (service) (rate(http_requests_total[1m]))', '{{service}}')], { unit: 'reqps' }),
    timeseries('Error rate per service (5xx %)', { x: 12, y: 9, w: 12, h: 8 }, [target(ERROR_RATE_BY_SERVICE, '{{service}}')], { unit: 'percent', min: 0 }),
    timeseries('p95 response time per service', { x: 0, y: 17, w: 12, h: 8 }, [
      target('histogram_quantile(0.95, sum by (service, le) (rate(http_request_duration_seconds_bucket[5m])))', '{{service}}'),
    ], { unit: 's' }),
    timeseries('Requests in progress', { x: 12, y: 17, w: 12, h: 8 }, [target('sum by (service) (http_requests_in_progress)', '{{service}}')]),
    timeseries('CPU usage', { x: 0, y: 25, w: 12, h: 8 }, [target('process_cpu_usage_percent', '{{service}}')], { unit: 'percent', min: 0 }),
    timeseries('Memory usage (RSS)', { x: 12, y: 25, w: 12, h: 8 }, [target('process_memory_usage_bytes', '{{service}}')], { unit: 'bytes', min: 0 }),
    timeseries('Active DB connections', { x: 0, y: 33, w: 12, h: 7 }, [target('database_connections_active', '{{service}}')], { min: 0 }),
    timeseries('RabbitMQ messages pending', { x: 12, y: 33, w: 12, h: 7 }, [target('sum by (queue) (rabbitmq_messages_pending)', '{{queue}}')], { min: 0 }),
  ],
  ['overview'],
);

// ---------------------------------------------------------- 2. Per-service metrics
const perService = dashboard(
  'ecommerce-services',
  '2 - Per-Service Metrics',
  'Order, Payment, Inventory, Customer, Shipping and Notification services',
  [
    row('Order Service', 0),
    timeseries('Orders created / failed (per 5m)', { x: 0, y: 1, w: 8, h: 8 }, [
      target('sum(increase(orders_created_total[5m]))', 'created'),
      target('sum(increase(orders_failed_total[5m]))', 'failed'),
    ], { min: 0 }),
    timeseries('Failed orders by reason (per 5m)', { x: 8, y: 1, w: 8, h: 8 }, [target('sum by (reason) (increase(orders_failed_total[5m]))', '{{reason}}')], { min: 0 }),
    timeseries('Order Service response time', { x: 16, y: 1, w: 8, h: 8 }, [
      target('histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{service="order-service"}[5m])))', 'p95'),
      target('histogram_quantile(0.50, sum by (le) (rate(http_request_duration_seconds_bucket{service="order-service"}[5m])))', 'p50'),
    ], { unit: 's' }),
    row('Payment Service', 9),
    timeseries('Payments processed by status (per 5m)', { x: 0, y: 10, w: 8, h: 8 }, [
      target('sum by (status, source) (increase(payments_processed_total[5m]))', '{{status}} ({{source}})'),
    ], { min: 0 }),
    timeseries('Failed payments (per 5m)', { x: 8, y: 10, w: 8, h: 8 }, [target('sum(increase(payments_processed_total{status="FAILED"}[5m]))', 'declined')], { min: 0 }),
    stat('Payment circuit breaker (order -> payment)', { x: 16, y: 10, w: 8, h: 8 }, [target('circuit_breaker_state{service="payment-service"}', '{{source}}')], {
      mappings: CIRCUIT_MAPPINGS,
      thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 1 }, { color: 'yellow', value: 2 }] },
      options: { colorMode: 'background', graphMode: 'none' },
    }),
    row('Inventory Service', 18),
    timeseries('Stock operations (per 5m)', { x: 0, y: 19, w: 8, h: 8 }, [
      target('sum by (operation, result) (increase(inventory_stock_operations_total[5m]))', '{{operation}} {{result}}'),
    ], { min: 0 }),
    stat('Low stock alerts (products under threshold)', { x: 8, y: 19, w: 4, h: 8 }, [target('inventory_low_stock_products')], {
      thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 1 }] },
      options: { colorMode: 'background' },
    }),
    panel('bargauge', 'Stock level per product', { x: 12, y: 19, w: 12, h: 8 }, [instant('sum by (sku) (inventory_stock_level)', '{{sku}}')], {
      min: 0,
      thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 5 }, { color: 'green', value: 20 }] },
      options: { orientation: 'horizontal', displayMode: 'gradient', reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false } },
    }),
    row('Customer Service', 27),
    timeseries('Customer lookups (per second)', { x: 0, y: 28, w: 12, h: 8 }, [
      target('sum by (source, result) (rate(customer_lookups_total[5m]))', '{{source}} {{result}}'),
    ], { unit: 'reqps', min: 0 }),
    timeseries('Customer Service response time', { x: 12, y: 28, w: 12, h: 8 }, [
      target('histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{service="customer-service"}[5m])))', 'p95'),
      target('sum(rate(http_request_duration_seconds_sum{service="customer-service"}[5m])) / clamp_min(sum(rate(http_request_duration_seconds_count{service="customer-service"}[5m])), 1e-9)', 'average'),
    ], { unit: 's' }),
    row('Shipping & Notification Services', 36),
    timeseries('Shipments created by trigger (per 5m)', { x: 0, y: 37, w: 12, h: 8 }, [
      target('sum by (trigger) (increase(shipments_created_total[5m]))', '{{trigger}}'),
    ], { min: 0 }),
    timeseries('Notifications sent by type (per 5m)', { x: 12, y: 37, w: 12, h: 8 }, [
      target('sum by (type) (increase(notifications_sent_total[5m]))', '{{type}}'),
    ], { min: 0 }),
  ],
  ['services'],
);

// ------------------------------------------------------------ 3. Resilience
const resilience = dashboard(
  'ecommerce-resilience',
  '3 - Resilience Monitoring',
  'Circuit breakers, retries, timeouts, fallbacks and rate limiting (Phase 5)',
  [
    panel('state-timeline', 'Circuit breaker states (caller -> service)', { x: 0, y: 0, w: 24, h: 9 }, [
      target('circuit_breaker_state', '{{source}} -> {{service}}'),
    ], {
      mappings: CIRCUIT_MAPPINGS,
      thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 1 }, { color: 'yellow', value: 2 }] },
      options: { showValue: 'auto', mergeValues: true, rowHeight: 0.8, legend: { showLegend: true, displayMode: 'list', placement: 'bottom' } },
    }),
    timeseries('Circuit breaker open events (per 5m)', { x: 0, y: 9, w: 8, h: 8 }, [
      target('sum by (source, service) (increase(circuit_breaker_opened_total[5m]))', '{{source}} -> {{service}}'),
    ], { min: 0 }),
    timeseries('Rejected requests - circuit open (per minute)', { x: 8, y: 9, w: 8, h: 8 }, [
      target('sum by (source, service) (increase(circuit_breaker_rejected_total[1m]))', '{{source}} -> {{service}}'),
    ], { min: 0 }),
    stat('Rejected requests (total)', { x: 16, y: 9, w: 8, h: 8 }, [target('sum(circuit_breaker_rejected_total)')], {
      thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 1 }] },
    }),
    timeseries('Retry attempts (per minute)', { x: 0, y: 17, w: 8, h: 8 }, [
      target('sum by (source, service) (increase(retry_attempts_total[1m]))', '{{source}} -> {{service}}'),
    ], { min: 0 }),
    timeseries('Timeout errors (per minute)', { x: 8, y: 17, w: 8, h: 8 }, [
      target('sum by (source, service) (increase(timeout_errors_total[1m]))', '{{source}} -> {{service}}'),
    ], { min: 0 }),
    timeseries('Fallback executions (per minute)', { x: 16, y: 17, w: 8, h: 8 }, [
      target('sum by (service, fallback) (increase(fallback_executions_total[1m]))', '{{fallback}} ({{service}})'),
    ], { min: 0 }),
    timeseries('Rate limited requests - HTTP 429 (per 5m)', { x: 0, y: 25, w: 12, h: 8 }, [
      target('sum by (service, limiter) (increase(rate_limit_rejected_total[5m]))', '{{service}} {{limiter}}'),
    ], { min: 0 }),
    timeseries('Queued work (RabbitMQ messages pending)', { x: 12, y: 25, w: 12, h: 8 }, [
      target('sum by (queue) (rabbitmq_messages_pending)', '{{queue}}'),
    ], { min: 0 }),
  ],
  ['resilience'],
);

// ------------------------------------------------------------ 4. Business
const business = dashboard(
  'ecommerce-business',
  '4 - Business Metrics',
  'Orders, revenue, top products and customer activity',
  [
    stat('Orders (last hour)', { x: 0, y: 0, w: 6, h: 5 }, [target('sum(increase(orders_created_total[1h]))')], { decimals: 0 }),
    stat('Revenue (total completed payments)', { x: 6, y: 0, w: 6, h: 5 }, [target('sum(payment_amount_total)')], { unit: 'currencyUSD', decimals: 2 }),
    stat('Revenue (last hour)', { x: 12, y: 0, w: 6, h: 5 }, [target('sum(increase(payment_amount_total[1h]))')], { unit: 'currencyUSD', decimals: 2 }),
    stat('Average order value', { x: 18, y: 0, w: 6, h: 5 }, [
      target('sum(order_value_total) / clamp_min(sum(orders_created_total{status="PAID"}), 1)'),
    ], { unit: 'currencyUSD', decimals: 2 }),
    timeseries('Orders per hour', { x: 0, y: 5, w: 12, h: 8 }, [
      target('sum by (status) (increase(orders_created_total[1h]))', 'accepted ({{status}})'),
      target('sum(increase(orders_failed_total[1h]))', 'failed'),
    ], { min: 0 }),
    timeseries('Revenue per hour', { x: 12, y: 5, w: 12, h: 8 }, [target('sum(increase(payment_amount_total[1h]))', 'revenue')], { unit: 'currencyUSD', min: 0 }),
    panel('bargauge', 'Top products sold (units, selected range)', { x: 0, y: 13, w: 12, h: 9 }, [
      instant('topk(5, sum by (product) (increase(order_items_sold_total[$__range])))', '{{product}}'),
    ], {
      min: 0,
      options: { orientation: 'horizontal', displayMode: 'gradient', reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false } },
    }),
    panel('piechart', 'Orders by status', { x: 12, y: 13, w: 12, h: 9 }, [instant('sum by (status) (orders_by_status)', '{{status}}')], {
      options: { pieType: 'donut', legend: { displayMode: 'table', placement: 'right', values: ['value'] }, reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false } },
    }),
    timeseries('Customer activity (per hour)', { x: 0, y: 22, w: 12, h: 8 }, [
      target('sum(increase(auth_logins_total{result="success"}[1h]))', 'logins'),
      target('sum(increase(auth_registrations_total{result="success"}[1h]))', 'registrations'),
      target('sum(increase(orders_created_total[1h]))', 'orders'),
    ], { min: 0 }),
    timeseries('Customer profile operations (per hour)', { x: 12, y: 22, w: 12, h: 8 }, [
      target('sum by (operation) (increase(customer_operations_total[1h]))', '{{operation}}'),
    ], { min: 0 }),
  ],
  ['business'],
);

// ------------------------------------------------- 5. Kubernetes (Phase 7)
// The `pod` and `namespace` labels are added by the in-cluster Prometheus
// (Kubernetes pod discovery, k8s/observability); they are absent under Compose.
const kubernetes = dashboard(
  'ecommerce-kubernetes',
  '5 - Kubernetes (Phase 7)',
  'Replicas, load balancing across pods and the Order Service autoscaling (HPA: CPU target 70% of the 100m request)',
  [
    stat('Order pods serving', { x: 0, y: 0, w: 6, h: 5 }, [target('count(up{job="order-service", namespace!=""} == 1)')], {
      description: 'Ready Order pods scraped by Prometheus: follows the HPA (min 2, max 8)',
      options: { graphMode: 'area' },
    }),
    stat('Order CPU vs request (HPA metric)', { x: 6, y: 0, w: 6, h: 5 }, [
      target('100 * avg(rate(process_cpu_seconds_total{job="order-service", namespace!=""}[1m])) / 0.1'),
    ], {
      unit: 'percent',
      decimals: 0,
      thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 70 }, { color: 'red', value: 150 }] },
    }),
    stat('Requests / second (Order)', { x: 12, y: 0, w: 6, h: 5 }, [target('sum(rate(http_requests_total{service="order-service"}[1m]))')], { unit: 'reqps', decimals: 1 }),
    stat('Order 5xx rate', { x: 18, y: 0, w: 6, h: 5 }, [
      target('100 * (sum(rate(http_requests_total{service="order-service", status=~"5.."}[1m])) or vector(0)) / clamp_min(sum(rate(http_requests_total{service="order-service"}[1m])), 1e-9)'),
    ], { unit: 'percent', decimals: 2, thresholds: errorThresholds }),
    timeseries('Pods per service', { x: 0, y: 5, w: 12, h: 8 }, [target('count by (job) (up{namespace!=""} == 1)', '{{job}}')], { min: 0, decimals: 0 }),
    timeseries('Order requests / second per pod (load balancing)', { x: 12, y: 5, w: 12, h: 8 }, [
      target('sum by (pod) (rate(http_requests_total{service="order-service", endpoint!="unmatched"}[1m]))', '{{pod}}'),
    ], { unit: 'reqps', min: 0 }),
    timeseries('Order CPU per pod (cores)', { x: 0, y: 13, w: 12, h: 8 }, [
      target('rate(process_cpu_seconds_total{job="order-service", namespace!=""}[1m])', '{{pod}}'),
      target('0.07 + 0 * sum(up{job="order-service", namespace!=""})', 'HPA target (70% of 100m)'),
    ], { min: 0, decimals: 3 }),
    timeseries('Order memory per pod (RSS)', { x: 12, y: 13, w: 12, h: 8 }, [
      target('process_resident_memory_bytes{job="order-service", namespace!=""}', '{{pod}}'),
    ], { unit: 'bytes', min: 0 }),
    timeseries('Requests / second per pod (all services)', { x: 0, y: 21, w: 24, h: 8 }, [
      target('sum by (pod) (rate(http_requests_total{namespace!="", endpoint!="unmatched"}[1m]))', '{{pod}}'),
    ], { unit: 'reqps', min: 0 }),
  ],
  ['kubernetes'],
);

mkdirSync(OUT, { recursive: true });
for (const [file, content] of [
  ['1-system-overview.json', overview],
  ['2-per-service.json', perService],
  ['3-resilience.json', resilience],
  ['4-business.json', business],
  ['5-kubernetes.json', kubernetes],
]) {
  writeFileSync(join(OUT, file), `${JSON.stringify(content, null, 2)}\n`);
  console.log(`wrote ${file} (${content.panels.length} panels)`);
}
