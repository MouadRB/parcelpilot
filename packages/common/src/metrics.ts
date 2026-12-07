import fs from 'node:fs';
import os from 'node:os';
import client from 'prom-client';
import { SERVICE_NAME } from './config';

/**
 * Prometheus metrics (Phase 6 - Pillar 2). Every service exposes GET /metrics.
 *
 * Label conventions:
 *  - `service` on application/infrastructure metrics = the emitting service
 *  - resilience metrics follow the spec `circuit_breaker_state{service}` where
 *    `service` is the downstream (protected) service and `source` the caller.
 */
export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

const registers = [registry];

// ---------------------------------------------------------------- application
export const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['service', 'method', 'endpoint', 'status'] as const,
  registers,
});

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['service', 'method', 'endpoint', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers,
});

export const httpRequestsInProgress = new client.Gauge({
  name: 'http_requests_in_progress',
  help: 'Number of HTTP requests currently being processed',
  labelNames: ['service', 'method'] as const,
  registers,
});

export const httpRequestErrorsTotal = new client.Counter({
  name: 'http_request_errors_total',
  help: 'Total number of failed HTTP requests (status >= 400)',
  labelNames: ['service', 'method', 'endpoint', 'status'] as const,
  registers,
});

// ----------------------------------------------------------------- resilience
export const CIRCUIT_STATE = { CLOSED: 0, OPEN: 1, HALF_OPEN: 2 } as const;

export const circuitBreakerState = new client.Gauge({
  name: 'circuit_breaker_state',
  help: 'Circuit breaker state: 0=CLOSED, 1=OPEN, 2=HALF_OPEN',
  labelNames: ['source', 'service'] as const,
  registers,
});

export const circuitBreakerOpenedTotal = new client.Counter({
  name: 'circuit_breaker_opened_total',
  help: 'Number of times the circuit breaker opened',
  labelNames: ['source', 'service'] as const,
  registers,
});

export const circuitBreakerRejectedTotal = new client.Counter({
  name: 'circuit_breaker_rejected_total',
  help: 'Requests rejected without calling the service because the circuit was open',
  labelNames: ['source', 'service'] as const,
  registers,
});

export const retryAttemptsTotal = new client.Counter({
  name: 'retry_attempts_total',
  help: 'Number of retry attempts performed for inter-service calls',
  labelNames: ['source', 'service'] as const,
  registers,
});

export const timeoutErrorsTotal = new client.Counter({
  name: 'timeout_errors_total',
  help: 'Number of inter-service calls that timed out',
  labelNames: ['source', 'service'] as const,
  registers,
});

export const fallbackExecutionsTotal = new client.Counter({
  name: 'fallback_executions_total',
  help: 'Number of times a fallback strategy was used',
  labelNames: ['source', 'service', 'fallback'] as const,
  registers,
});

export const rateLimitRejectedTotal = new client.Counter({
  name: 'rate_limit_rejected_total',
  help: 'Requests rejected with HTTP 429 by a rate limiter',
  labelNames: ['service', 'limiter'] as const,
  registers,
});

// ------------------------------------------------------------- infrastructure
let lastCpuUsage = process.cpuUsage();
let lastCpuSample = process.hrtime.bigint();

new client.Gauge({
  name: 'process_cpu_usage_percent',
  help: 'Process CPU usage in percent of one core since the previous scrape',
  labelNames: ['service'] as const,
  registers,
  collect() {
    const now = process.hrtime.bigint();
    const usage = process.cpuUsage(lastCpuUsage);
    const elapsedMicros = Number(now - lastCpuSample) / 1000;
    lastCpuUsage = process.cpuUsage();
    lastCpuSample = now;
    if (elapsedMicros > 0) {
      this.set({ service: SERVICE_NAME }, ((usage.user + usage.system) / elapsedMicros) * 100);
    }
  },
});

new client.Gauge({
  name: 'process_memory_usage_bytes',
  help: 'Resident memory used by the process in bytes',
  labelNames: ['service'] as const,
  registers,
  collect() {
    this.set({ service: SERVICE_NAME }, process.memoryUsage().rss);
  },
});

/** Container memory limit (cgroup v2 / v1), falls back to host memory. */
function readMemoryLimit(): number {
  const candidates = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'];
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      const value = Number(raw);
      // cgroup v1 reports a huge number when unlimited
      if (raw !== 'max' && Number.isFinite(value) && value > 0 && value < os.totalmem()) return value;
    } catch {
      // not available on this platform
    }
  }
  return os.totalmem();
}

const memoryLimit = readMemoryLimit();
new client.Gauge({
  name: 'process_memory_limit_bytes',
  help: 'Memory available to the process (container limit or host memory) in bytes',
  labelNames: ['service'] as const,
  registers,
  collect() {
    this.set({ service: SERVICE_NAME }, memoryLimit);
  },
});

// ------------------------------------------------- helpers for service metrics
export function createCounter<T extends string>(config: client.CounterConfiguration<T>): client.Counter<T> {
  return new client.Counter({ ...config, registers });
}

export function createGauge<T extends string>(config: client.GaugeConfiguration<T>): client.Gauge<T> {
  return new client.Gauge({ ...config, registers });
}

export function createHistogram<T extends string>(config: client.HistogramConfiguration<T>): client.Histogram<T> {
  return new client.Histogram({ ...config, registers });
}

export { client as promClient };
