import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Database, MessageBroker, Outbox, ServiceClient } from '@ecom/common';
import type { Clients } from '../src/clients';

/** Throwaway PostgreSQL (Docker) for repository / orchestration tests. */
export async function startDatabase(schema: string): Promise<{ db: Database; container: StartedPostgreSqlContainer }> {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  const db = new Database(container.getConnectionUri());
  await db.migrate(schema);
  return { db, container };
}

export type Reply = [status: number, body?: unknown] | Promise<[status: number, body?: unknown]>;
type Handler = (body: any, path: string) => Reply;

export interface RecordedCall {
  method: string;
  path: string;
  body: any;
}

/**
 * Fake downstream services: one local HTTP server, handlers keyed by "METHOD /path-regex".
 * An unmatched call answers 500 so a missing stub is visible as an "unavailable" dependency.
 */
export class FakeServices {
  readonly calls: RecordedCall[] = [];
  private handlers: Array<{ method: string; path: RegExp; handler: Handler }> = [];
  private server!: http.Server;
  baseURL = '';

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', async () => {
        const path = (req.url ?? '/').split('?')[0]!;
        const body = raw ? JSON.parse(raw) : undefined;
        this.calls.push({ method: req.method!, path, body });
        const match = this.handlers.find((h) => h.method === req.method && h.path.test(path));
        const [status, payload] = match ? await match.handler(body, path) : [500, { error: { code: 'NO_STUB' } }];
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(payload === undefined ? '' : JSON.stringify(payload));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.baseURL = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  on(method: string, path: RegExp, handler: Handler): this {
    this.handlers.unshift({ method, path, handler }); // latest registration wins
    return this;
  }

  reset(): void {
    this.handlers = [];
    this.calls.length = 0;
  }

  callsTo(method: string, path: RegExp): RecordedCall[] {
    return this.calls.filter((call) => call.method === method && path.test(call.path));
  }
}

/** Clients without retries/breakers so failure scenarios are fast and deterministic. */
export function fakeClients(baseURL: string): Clients {
  const client = (service: string) => new ServiceClient({ service, baseURL, timeoutMs: 1000, retry: false, circuitBreaker: false });
  return {
    customers: client('customer-service'),
    inventory: client('inventory-service'),
    payments: client('payment-service'),
    shipping: client('shipping-service'),
    notifications: client('notification-service'),
  };
}

/** Outbox whose relay never publishes (broker disconnected): tests assert the outbox rows. */
export function offlineOutbox(db: Database): Outbox {
  return new Outbox(db, { connected: false } as unknown as MessageBroker);
}

export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('waitFor: condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
