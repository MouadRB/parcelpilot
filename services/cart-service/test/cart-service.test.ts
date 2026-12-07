import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { createApp, finalizeApp, signAccessToken, type AuthUser } from '@ecom/common';
import { CartRepository } from '../src/repository';
import { cartRouter } from '../src/routes';

/** Cart API against a real DynamoDB Local (same SDK calls as on AWS) with real JWTs. */
let container: StartedTestContainer;
let carts: CartRepository;
let server: Server;
let baseURL: string;

const customer: AuthUser = { id: crypto.randomUUID(), role: 'customer', email: 'c@example.com', customerId: crypto.randomUUID() };
const other: AuthUser = { id: crypto.randomUUID(), role: 'customer', email: 'o@example.com', customerId: crypto.randomUUID() };
const staff: AuthUser = { id: crypto.randomUUID(), role: 'staff', email: 's@example.com', customerId: null };
const A = crypto.randomUUID();
const B = crypto.randomUUID();

async function call(method: string, path: string, user?: AuthUser, body?: unknown) {
  const response = await fetch(`${baseURL}${path}`, {
    method,
    headers: {
      ...(user ? { Authorization: `Bearer ${signAccessToken(user, 60)}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

beforeAll(async () => {
  container = await new GenericContainer('amazon/dynamodb-local:2.5.4')
    .withExposedPorts(8000)
    .withCommand(['-jar', 'DynamoDBLocal.jar', '-inMemory', '-sharedDb'])
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
  // DynamoDB Local accepts any credentials; these are not AWS keys
  process.env.AWS_ACCESS_KEY_ID = 'local';
  process.env.AWS_SECRET_ACCESS_KEY = 'local';
  carts = new CartRepository('test-carts', {
    region: 'us-east-1',
    endpoint: `http://${container.getHost()}:${container.getMappedPort(8000)}`,
  });
  await carts.ensureTable();
  await carts.ensureTable(); // idempotent

  const app = createApp({ healthChecks: [{ name: 'dynamodb', critical: true, check: () => carts.healthCheck() }] });
  app.use('/carts', cartRouter(carts));
  finalizeApp(app);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  server?.close();
  carts?.destroy();
  await container?.stop();
});

describe('cart API', () => {
  it('starts empty, stores the cart in DynamoDB and returns it', async () => {
    expect((await call('GET', '/carts/me', customer)).body).toMatchObject({ customerId: customer.customerId, items: [] });

    const put = await call('PUT', '/carts/me', customer, { items: [{ productId: A, quantity: 2 }, { productId: B, quantity: 1 }] });
    expect(put.status).toBe(200);
    expect(put.body.updatedAt).toEqual(expect.any(String));

    // read back straight from the table
    const stored = await carts.get(customer.customerId!);
    expect(stored.items).toEqual([{ productId: A, quantity: 2 }, { productId: B, quantity: 1 }]);
    expect((await call('GET', '/carts/me', customer)).body.items).toHaveLength(2);
  });

  it('merges duplicate lines and caps quantities', async () => {
    const put = await call('PUT', '/carts/me', customer, { items: [{ productId: A, quantity: 60 }, { productId: A, quantity: 60 }] });
    expect(put.body.items).toEqual([{ productId: A, quantity: 100 }]);
  });

  it('keeps carts separate per customer', async () => {
    await call('PUT', '/carts/me', other, { items: [{ productId: B, quantity: 3 }] });
    expect((await call('GET', '/carts/me', customer)).body.items).toEqual([{ productId: A, quantity: 100 }]);
    expect((await call('GET', '/carts/me', other)).body.items).toEqual([{ productId: B, quantity: 3 }]);
  });

  it('clears the cart', async () => {
    expect((await call('DELETE', '/carts/me', customer)).status).toBe(204);
    expect((await call('GET', '/carts/me', customer)).body.items).toEqual([]);
  });

  it('validates input', async () => {
    expect((await call('PUT', '/carts/me', customer, { items: [{ productId: 'nope', quantity: 1 }] })).status).toBe(400);
    expect((await call('PUT', '/carts/me', customer, { items: [{ productId: A, quantity: 0 }] })).status).toBe(400);
    const tooMany = Array.from({ length: 51 }, () => ({ productId: crypto.randomUUID(), quantity: 1 }));
    expect((await call('PUT', '/carts/me', customer, { items: tooMany })).status).toBe(400);
  });

  it('requires a customer token', async () => {
    expect((await call('GET', '/carts/me')).status).toBe(401);
    expect((await call('GET', '/carts/me', staff)).status).toBe(403);
  });

  it('reports DynamoDB in readiness', async () => {
    const ready = await call('GET', '/ready');
    expect(ready.body).toMatchObject({ status: 'UP', checks: { dynamodb: 'UP' } });
  });
});
