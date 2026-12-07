/**
 * Distributed tracing with OpenTelemetry -> Jaeger (Phase 6 - Feature 5).
 *
 * Preloaded with `node -r @ecom/common/tracing` so instrumentation patches
 * http, express, pg, amqplib and winston before the service code loads them.
 * W3C `traceparent` headers propagate the trace across services (the NGINX
 * gateway starts the trace) and trace ids are injected into every log line.
 *
 * Configured through standard env vars: OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT.
 */
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';

const enabled = (process.env.TRACING_ENABLED ?? 'true').toLowerCase() !== 'false';

if (enabled) {
  const quietPaths = new Set(['/health', '/ready', '/metrics']);
  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? process.env.SERVICE_NAME ?? 'unknown-service',
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
        '@opentelemetry/instrumentation-dns': { enabled: false },
        '@opentelemetry/instrumentation-net': { enabled: false },
        '@opentelemetry/instrumentation-http': {
          ignoreIncomingRequestHook: (request) => quietPaths.has((request.url ?? '').split('?')[0] ?? ''),
        },
      }),
    ],
  });
  sdk.start();

  const shutdown = () => {
    sdk.shutdown().catch(() => undefined);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
