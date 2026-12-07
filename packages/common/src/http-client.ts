import http from 'node:http';
import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios';
import CircuitBreaker from 'opossum';
import { internalApiKey } from './auth';
import { SERVICE_NAME, envInt } from './config';
import { getContext } from './context';
import { serviceLookup } from './dns';
import { logger } from './logger';
import {
  CIRCUIT_STATE,
  circuitBreakerOpenedTotal,
  circuitBreakerRejectedTotal,
  circuitBreakerState,
  retryAttemptsTotal,
  timeoutErrorsTotal,
} from './metrics';
import { DEFAULT_RETRY_POLICY, RetryPolicy, withRetry } from './retry';

/**
 * Resilient inter-service HTTP client (Phase 2 synchronous communication + Phase 5).
 *
 *   caller -> retry (exp. backoff + jitter) -> circuit breaker (+ bulkhead) -> axios (explicit timeout)
 *
 * - every call has an explicit timeout (Feature 3)
 * - retries only network errors, timeouts and 5xx; never 4xx (Feature 2)
 * - the circuit breaker sees every attempt; when OPEN calls fail fast (Feature 1)
 * - the caller decides the fallback using the typed UpstreamError (Feature 4)
 * - correlation id and user context are propagated to the downstream service
 */

export type UpstreamErrorKind = 'timeout' | 'network' | 'server' | 'client' | 'circuit_open' | 'bulkhead_full';

export class UpstreamError extends Error {
  constructor(
    readonly service: string,
    readonly kind: UpstreamErrorKind,
    message: string,
    readonly statusCode?: number,
    readonly responseBody?: unknown,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }

  /** Transient failures worth retrying: network errors, timeouts and 5xx responses. */
  get retryable(): boolean {
    return this.kind === 'timeout' || this.kind === 'network' || this.kind === 'server';
  }

  /** The downstream service could not give a business answer (fallback territory). */
  get unavailable(): boolean {
    return this.kind !== 'client';
  }

  /** Business error code returned by the downstream service, e.g. INSUFFICIENT_STOCK. */
  get errorCode(): string | undefined {
    const body = this.responseBody as { error?: { code?: unknown } } | undefined;
    return typeof body?.error?.code === 'string' ? body.error.code : undefined;
  }

  get errorDetails(): unknown {
    return (this.responseBody as { error?: { details?: unknown } } | undefined)?.error?.details;
  }
}

export interface CircuitBreakerPolicy {
  errorThresholdPercentage: number;
  resetTimeoutMs: number;
  volumeThreshold: number;
  rollingWindowMs: number;
  capacity: number;
}

export const DEFAULT_CIRCUIT_BREAKER_POLICY: CircuitBreakerPolicy = {
  errorThresholdPercentage: envInt('CB_ERROR_THRESHOLD_PERCENTAGE', 50),
  resetTimeoutMs: envInt('CB_RESET_TIMEOUT_MS', 30_000),
  volumeThreshold: envInt('CB_VOLUME_THRESHOLD', 10),
  // Statistics window. It must hold >= volumeThreshold calls even when every call
  // waits the full 5s timeout and is retried (~1 call / 6.7s for a sequential client),
  // so opossum's 10s default could never evaluate. Reset when the circuit closes.
  rollingWindowMs: envInt('CB_ROLLING_WINDOW_MS', 120_000),
  capacity: envInt('CB_BULKHEAD_CAPACITY', 25),
};

export interface ServiceClientOptions {
  /** Logical name of the downstream service, used in logs and metric labels. */
  service: string;
  baseURL: string;
  timeoutMs: number;
  retry?: Partial<RetryPolicy> | false;
  circuitBreaker?: Partial<CircuitBreakerPolicy> | false;
}

export interface RequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  data?: unknown;
  params?: Record<string, unknown>;
  headers?: Record<string, string>;
  /** Override the retry policy for a single call (e.g. disable retries). */
  retry?: Partial<RetryPolicy> | false;
}

export type CircuitState = keyof typeof CIRCUIT_STATE;

export class ServiceClient {
  private readonly http: AxiosInstance;
  private breaker?: CircuitBreaker<[RequestOptions], AxiosResponse>;
  private readonly retryPolicy: RetryPolicy | false;
  private readonly labels: { source: string; service: string };

  constructor(private readonly options: ServiceClientOptions) {
    this.labels = { source: SERVICE_NAME, service: options.service };
    // non-blocking DNS: a dead dependency must not starve calls to healthy ones
    this.http = axios.create({ baseURL: options.baseURL, httpAgent: new http.Agent({ lookup: serviceLookup }) });
    this.retryPolicy = options.retry === false ? false : { ...DEFAULT_RETRY_POLICY, ...options.retry };

    if (options.circuitBreaker !== false) {
      this.breaker = this.createBreaker({ ...DEFAULT_CIRCUIT_BREAKER_POLICY, ...options.circuitBreaker });
    }
    circuitBreakerState.set(this.labels, CIRCUIT_STATE.CLOSED);
  }

  private createBreaker(policy: CircuitBreakerPolicy): CircuitBreaker<[RequestOptions], AxiosResponse> {
    const breaker = new CircuitBreaker((request: RequestOptions) => this.send(request), {
      name: `${SERVICE_NAME}->${this.options.service}`,
      // axios enforces the per-call timeout; this is a safety net slightly above it
      timeout: this.options.timeoutMs + 1000,
      errorThresholdPercentage: policy.errorThresholdPercentage,
      resetTimeout: policy.resetTimeoutMs,
      volumeThreshold: policy.volumeThreshold,
      rollingCountTimeout: policy.rollingWindowMs,
      rollingCountBuckets: 12,
      capacity: policy.capacity,
      // 4xx answers are valid business responses, the service is healthy
      errorFilter: (error: unknown) => error instanceof UpstreamError && error.kind === 'client',
    });
    this.registerBreakerEvents(breaker, policy);
    return breaker;
  }

  get serviceName(): string {
    return this.options.service;
  }

  get circuitState(): CircuitState {
    if (!this.breaker) return 'CLOSED';
    if (this.breaker.opened) return 'OPEN';
    if (this.breaker.halfOpen) return 'HALF_OPEN';
    return 'CLOSED';
  }

  get circuitStats(): Record<string, unknown> {
    if (!this.breaker) return { enabled: false };
    const stats = this.breaker.stats;
    return {
      enabled: true,
      state: this.circuitState,
      fires: stats.fires,
      successes: stats.successes,
      failures: stats.failures,
      rejects: stats.rejects,
      timeouts: stats.timeouts,
      fallbacks: stats.fallbacks,
    };
  }

  async get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
    return this.request<T>({ method: 'GET', url, params });
  }

  async post<T>(url: string, data?: unknown, extra?: Partial<RequestOptions>): Promise<T> {
    return this.request<T>({ method: 'POST', url, data, ...extra });
  }

  async patch<T>(url: string, data?: unknown): Promise<T> {
    return this.request<T>({ method: 'PATCH', url, data });
  }

  async delete<T>(url: string): Promise<T> {
    return this.request<T>({ method: 'DELETE', url });
  }

  async request<T>(request: RequestOptions): Promise<T> {
    const policy = request.retry === false || this.retryPolicy === false ? false : { ...this.retryPolicy, ...request.retry };
    const attempt = async (): Promise<AxiosResponse> => {
      try {
        return this.breaker ? await this.breaker.fire(request) : await this.send(request);
      } catch (error) {
        throw this.normalizeError(error);
      }
    };

    try {
      const response = policy
        ? await withRetry(attempt, {
            ...policy,
            shouldRetry: (error) => error instanceof UpstreamError && error.retryable,
            onRetry: (error, retryNumber, delayMs) => {
              retryAttemptsTotal.inc(this.labels);
              logger.warn('http.client.retry', `Retrying call to ${this.options.service}`, {
                targetService: this.options.service,
                method: request.method,
                url: request.url,
                retryNumber,
                maxRetries: policy.maxRetries,
                delayMs,
                error,
              });
            },
          })
        : await attempt();
      return response.data as T;
    } catch (error) {
      const upstream = this.normalizeError(error);
      const log = upstream.kind === 'client' ? logger.info : logger.warn;
      log('http.client.failed', `Call to ${this.options.service} failed (${upstream.kind})`, {
        targetService: this.options.service,
        method: request.method,
        url: request.url,
        errorKind: upstream.kind,
        statusCode: upstream.statusCode,
        errorCode: upstream.errorCode,
      });
      throw upstream;
    }
  }

  private async send(request: RequestOptions): Promise<AxiosResponse> {
    const context = getContext();
    const headers: Record<string, string> = { ...request.headers, 'X-Internal-Token': internalApiKey() };
    if (context?.correlationId) headers['X-Correlation-ID'] = context.correlationId;
    if (context?.user) {
      headers['X-User-Id'] = context.user.id;
      headers['X-User-Role'] = context.user.role;
      if (context.user.customerId) headers['X-Customer-Id'] = context.user.customerId;
    }

    const config: AxiosRequestConfig = {
      method: request.method,
      url: request.url,
      data: request.data,
      params: request.params,
      headers,
      timeout: this.options.timeoutMs,
      // hard deadline for the whole exchange (axios' timeout alone is per socket inactivity)
      signal: AbortSignal.timeout(this.options.timeoutMs),
    };

    const startedAt = Date.now();
    logger.debug('http.client.request', `Calling ${this.options.service}`, {
      targetService: this.options.service,
      method: request.method,
      url: request.url,
      timeoutMs: this.options.timeoutMs,
    });
    try {
      const response = await this.http.request(config);
      logger.info('http.client.response', `${this.options.service} responded ${response.status}`, {
        targetService: this.options.service,
        method: request.method,
        url: request.url,
        statusCode: response.status,
        durationMs: Date.now() - startedAt,
      });
      return response;
    } catch (error) {
      const upstream = this.normalizeError(error);
      const log = upstream.kind === 'client' ? logger.debug : logger.warn;
      log('http.client.error', `Call to ${this.options.service} failed: ${upstream.message}`, {
        targetService: this.options.service,
        method: request.method,
        url: request.url,
        errorKind: upstream.kind,
        statusCode: upstream.statusCode,
        durationMs: Date.now() - startedAt,
      });
      throw upstream;
    }
  }

  private normalizeError(error: unknown): UpstreamError {
    if (error instanceof UpstreamError) return error;
    const service = this.options.service;
    const code = (error as { code?: string } | undefined)?.code;

    if (code === 'EOPENBREAKER') {
      return new UpstreamError(service, 'circuit_open', `Circuit breaker for ${service} is OPEN`);
    }
    if (code === 'ESEMLOCKED') {
      return new UpstreamError(service, 'bulkhead_full', `Too many concurrent calls to ${service} (bulkhead full)`);
    }
    if (axios.isAxiosError(error)) {
      if (error.response) {
        const status = error.response.status;
        return new UpstreamError(
          service,
          status >= 500 ? 'server' : 'client',
          `${service} responded with HTTP ${status}`,
          status,
          error.response.data,
        );
      }
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || error.code === 'ERR_CANCELED') {
        timeoutErrorsTotal.inc(this.labels);
        return new UpstreamError(service, 'timeout', `${service} did not respond within ${this.options.timeoutMs}ms`);
      }
      return new UpstreamError(service, 'network', `${service} is unreachable (${error.code ?? error.message})`);
    }
    if (code === 'ETIMEDOUT') {
      timeoutErrorsTotal.inc(this.labels);
      return new UpstreamError(service, 'timeout', `${service} did not respond within ${this.options.timeoutMs}ms`);
    }
    const message = error instanceof Error ? error.message : String(error);
    return new UpstreamError(service, 'network', `${service} call failed: ${message}`);
  }

  private registerBreakerEvents(breaker: CircuitBreaker<[RequestOptions], AxiosResponse>, policy: CircuitBreakerPolicy): void {
    const resetTimeoutMs = policy.resetTimeoutMs;
    const meta = { targetService: this.options.service };
    breaker.on('open', () => {
      circuitBreakerState.set(this.labels, CIRCUIT_STATE.OPEN);
      circuitBreakerOpenedTotal.inc(this.labels);
      logger.warn('circuit_breaker.opened', `Circuit breaker OPEN for ${this.options.service}: failing fast`, {
        ...meta,
        circuitState: 'OPEN',
        resetTimeoutMs,
      });
    });
    breaker.on('halfOpen', () => {
      circuitBreakerState.set(this.labels, CIRCUIT_STATE.HALF_OPEN);
      logger.info('circuit_breaker.half_open', `Circuit breaker HALF-OPEN for ${this.options.service}: sending a test request`, {
        ...meta,
        circuitState: 'HALF_OPEN',
      });
    });
    breaker.on('close', () => {
      circuitBreakerState.set(this.labels, CIRCUIT_STATE.CLOSED);
      logger.info('circuit_breaker.closed', `Circuit breaker CLOSED for ${this.options.service}: service recovered`, {
        ...meta,
        circuitState: 'CLOSED',
      });
      // opossum keeps the old failures in its window, so a recovered service would trip
      // the circuit again on its first error. Like Resilience4j, start fresh statistics.
      if (this.breaker === breaker) {
        this.breaker = this.createBreaker(policy);
        setImmediate(() => breaker.shutdown());
      }
    });
    breaker.on('reject', () => {
      circuitBreakerRejectedTotal.inc(this.labels);
    });
  }
}
