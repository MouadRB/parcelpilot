import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runWithContext } from '../src/context';
import { ServiceClient, UpstreamError } from '../src/http-client';

/**
 * Exercises the resilient client against a real local HTTP server:
 * retries, timeouts, 4xx handling, circuit breaker and header propagation.
 */
let server: http.Server;
let baseURL: string;
const hits: Record<string, number> = {};
let lastHeaders: http.IncomingHttpHeaders = {};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const path = req.url ?? '/';
    hits[path] = (hits[path] ?? 0) + 1;
    lastHeaders = req.headers;
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/ok') return reply(200, { ok: true });
    if (path === '/flaky') return hits[path]! < 3 ? reply(503, { error: { code: 'DOWN' } }) : reply(200, { ok: true });
    if (path === '/always-500') return reply(500, { error: { code: 'BROKEN' } });
    if (path === '/not-found') return reply(404, { error: { code: 'NOT_FOUND', details: { id: 1 } } });
    if (path === '/slow') {
      setTimeout(() => reply(200, { ok: true }), 1000);
      return;
    }
    reply(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const fastRetry = { baseDelayMs: 10, maxDelayMs: 50 };

describe('ServiceClient', () => {
  it('propagates correlation id, user context and the internal token', async () => {
    const client = new ServiceClient({ service: 'test', baseURL, timeoutMs: 500, circuitBreaker: false });
    await runWithContext(
      { correlationId: 'corr-123', user: { id: 'u1', role: 'customer', email: 'a@b.c', customerId: 'c1' } },
      () => client.get('/ok'),
    );
    expect(lastHeaders['x-correlation-id']).toBe('corr-123');
    expect(lastHeaders['x-user-id']).toBe('u1');
    expect(lastHeaders['x-user-role']).toBe('customer');
    expect(lastHeaders['x-customer-id']).toBe('c1');
    expect(lastHeaders['x-internal-token']).toBe('test-internal-key');
  });

  it('retries 5xx responses until success', async () => {
    const client = new ServiceClient({ service: 'test', baseURL, timeoutMs: 500, retry: fastRetry, circuitBreaker: false });
    await expect(client.get('/flaky')).resolves.toEqual({ ok: true });
    expect(hits['/flaky']).toBe(3);
  });

  it('gives up after 3 retries (4 attempts)', async () => {
    const client = new ServiceClient({ service: 'test', baseURL, timeoutMs: 500, retry: fastRetry, circuitBreaker: false });
    await expect(client.get('/always-500')).rejects.toMatchObject({ kind: 'server', statusCode: 500 });
    expect(hits['/always-500']).toBe(4);
  });

  it('never retries 4xx and exposes the business error', async () => {
    const client = new ServiceClient({ service: 'test', baseURL, timeoutMs: 500, retry: fastRetry, circuitBreaker: false });
    const error = (await client.get('/not-found').catch((e: unknown) => e)) as UpstreamError;
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error.kind).toBe('client');
    expect(error.errorCode).toBe('NOT_FOUND');
    expect(error.errorDetails).toEqual({ id: 1 });
    expect(hits['/not-found']).toBe(1);
  });

  it('times out slow calls', async () => {
    const client = new ServiceClient({ service: 'test', baseURL, timeoutMs: 200, retry: false, circuitBreaker: false });
    const started = Date.now();
    await expect(client.get('/slow')).rejects.toMatchObject({ kind: 'timeout' });
    expect(Date.now() - started).toBeLessThan(800);
  });

  it('opens the circuit after 50% failures and then fails fast', async () => {
    const client = new ServiceClient({
      service: 'breaker-test',
      baseURL,
      timeoutMs: 500,
      retry: false,
      circuitBreaker: { volumeThreshold: 4, resetTimeoutMs: 60_000 },
    });
    for (let i = 0; i < 4; i++) await client.get('/always-500').catch(() => undefined);
    expect(client.circuitState).toBe('OPEN');

    const before = hits['/always-500'];
    const started = Date.now();
    await expect(client.get('/always-500')).rejects.toMatchObject({ kind: 'circuit_open' });
    expect(Date.now() - started).toBeLessThan(100);
    expect(hits['/always-500']).toBe(before);
  });

  it('does not count 4xx answers as circuit failures', async () => {
    const client = new ServiceClient({
      service: 'breaker-4xx',
      baseURL,
      timeoutMs: 500,
      retry: false,
      circuitBreaker: { volumeThreshold: 2 },
    });
    for (let i = 0; i < 5; i++) await client.get('/not-found').catch(() => undefined);
    expect(client.circuitState).toBe('CLOSED');
  });

  it('goes HALF_OPEN after the reset timeout, closes on success and starts fresh statistics', async () => {
    const client = new ServiceClient({
      service: 'breaker-recovery',
      baseURL,
      timeoutMs: 500,
      retry: false,
      circuitBreaker: { volumeThreshold: 4, resetTimeoutMs: 150 },
    });
    for (let i = 0; i < 4; i++) await client.get('/always-500').catch(() => undefined);
    expect(client.circuitState).toBe('OPEN');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(client.circuitState).toBe('HALF_OPEN');
    await expect(client.get('/ok')).resolves.toEqual({ ok: true });
    expect(client.circuitState).toBe('CLOSED');
    // the old failures must not re-open the circuit on the first new error
    await client.get('/always-500').catch(() => undefined);
    expect(client.circuitState).toBe('CLOSED');
  });

  it('stops retrying as soon as the circuit opens', async () => {
    const client = new ServiceClient({
      service: 'breaker-retry',
      baseURL,
      timeoutMs: 500,
      retry: fastRetry,
      circuitBreaker: { volumeThreshold: 2, resetTimeoutMs: 60_000 },
    });
    const before = hits['/always-500'] ?? 0;
    await expect(client.get('/always-500')).rejects.toMatchObject({ kind: 'circuit_open' });
    // attempts 1 and 2 reach the server and open the circuit; attempt 3 is rejected locally
    expect(hits['/always-500']! - before).toBe(2);
  });
});
