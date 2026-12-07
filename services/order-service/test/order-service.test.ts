import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuthUser, CommunicationMode, Database } from '@ecom/common';
import { OrderService } from '../src/order-service';
import { OrderRepository, SCHEMA } from '../src/repository';
import { FakeServices, fakeClients, offlineOutbox, startDatabase, waitFor } from './helpers';

/**
 * Order orchestration against a real PostgreSQL and fake downstream services.
 * Covers the happy paths of both communication modes, every failure branch of
 * order creation, deferred payments, cancellation and the reconciler.
 */
let db: Database;
let container: StartedPostgreSqlContainer;
let orders: OrderRepository;
const fake = new FakeServices();

const CUSTOMER_ID = crypto.randomUUID();
const PRODUCT_A = crypto.randomUUID();
const PRODUCT_B = crypto.randomUUID();
const customer: AuthUser = { id: crypto.randomUUID(), role: 'customer', email: 'alice@example.com', customerId: CUSTOMER_ID };
const admin: AuthUser = { id: crypto.randomUUID(), role: 'admin', email: 'admin@example.com', customerId: null };
const address = { street: '1 rue de Paris', city: 'Paris', postalCode: '75001', country: 'France' };

const orderInput = { items: [{ productId: PRODUCT_A, quantity: 2 }, { productId: PRODUCT_B, quantity: 1 }], paymentMethod: { type: 'card' as const, token: 'tok_visa' } };

function service(mode: CommunicationMode = 'hybrid'): OrderService {
  return new OrderService(db, orders, offlineOutbox(db), fakeClients(fake.baseURL), mode, 3600);
}

/** Every downstream call succeeds. */
function happyPath(): void {
  fake
    .on('GET', /^\/internal\/customers\//, () => [200, { id: CUSTOMER_ID, firstName: 'Alice', lastName: 'Martin', email: 'alice@example.com', address }])
    .on('POST', /^\/internal\/reservations$/, (body) => [
      201,
      {
        orderId: body.orderId,
        items: [
          { productId: PRODUCT_A, sku: 'MOUSE', name: 'Mouse', unitPrice: 29.99, quantity: 2 },
          { productId: PRODUCT_B, sku: 'HUB', name: 'Hub', unitPrice: 24.5, quantity: 1 },
        ],
        totalAmount: 84.48,
      },
    ])
    .on('POST', /^\/internal\/reservations\/.+\/(commit|release)$/, () => [200, {}])
    .on('POST', /^\/internal\/payments$/, () => [201, { id: crypto.randomUUID(), status: 'COMPLETED' }])
    .on('POST', /^\/internal\/payments\/.+\/refund$/, () => [200, {}])
    .on('POST', /^\/internal\/shipments$/, () => [201, { id: crypto.randomUUID(), trackingNumber: 'DHL123', carrier: 'DHL', estimatedDelivery: '2030-01-01' }])
    .on('POST', /^\/internal\/notifications$/, () => [201, { data: [] }]);
}

async function outboxFor(orderId: string): Promise<Array<{ kind: string; destination: string; type: string }>> {
  const { rows } = await db.query<{ kind: string; destination: string; type: string }>(
    'test.outbox',
    `SELECT destination_kind AS kind, destination, envelope->>'type' AS type FROM outbox
     WHERE envelope->'data'->>'orderId' = $1 ORDER BY id`,
    [orderId],
  );
  return rows;
}

beforeAll(async () => {
  ({ db, container } = await startDatabase(SCHEMA));
  orders = new OrderRepository(db);
  await fake.start();
}, 120_000);

afterAll(async () => {
  await fake.stop();
  await db?.close();
  await container?.stop();
});

beforeEach(async () => {
  fake.reset();
  await db.query('test.truncate', 'TRUNCATE orders, order_items, order_status_history, outbox CASCADE');
});

describe('order creation', () => {
  it('hybrid: reserves, prices and charges the order (PAID) and emits order.created', async () => {
    happyPath();
    const result = await service('hybrid').create(orderInput, customer);

    expect(result.httpStatus).toBe(201);
    expect(result.order.status).toBe('PAID');
    expect(result.order.totalAmount).toBe(84.48);
    expect(result.order.items.map((item) => item.unitPrice).sort()).toEqual([24.5, 29.99]);
    expect(result.order).not.toHaveProperty('paymentMethod'); // never returned to clients
    expect(fake.callsTo('POST', /^\/internal\/payments$/)[0]!.body).toMatchObject({ orderId: result.order.id, amount: 84.48 });
    // hybrid: shipping is event-driven, never called over REST
    expect(fake.callsTo('POST', /^\/internal\/shipments$/)).toHaveLength(0);
    expect(await outboxFor(result.order.id)).toEqual([{ kind: 'event', destination: 'order.created', type: 'order.created' }]);

    await waitFor(async () => (await orders.findById(result.order.id))!.inventoryStatus === 'COMMITTED');
    const history = await orders.history(result.order.id);
    expect(history.map((entry) => entry.to)).toEqual(['PENDING', 'PAID']);
  });

  it('sync: ships over REST and notifies the customer', async () => {
    happyPath();
    const result = await service('sync').create(orderInput, customer);

    expect(result.httpStatus).toBe(201);
    expect(result.order.status).toBe('SHIPPED');
    expect(result.order.trackingNumber).toBe('DHL123');
    await waitFor(() => fake.callsTo('POST', /^\/internal\/notifications$/).length >= 2);
    const types = fake.callsTo('POST', /^\/internal\/notifications$/).map((call) => call.body.type);
    expect(types).toEqual(expect.arrayContaining(['PAYMENT_COMPLETED', 'ORDER_SHIPPED']));
    expect(await outboxFor(result.order.id)).toEqual([]); // sync mode publishes no order events here
  });

  it('records a FAILED order and answers 409 when stock is insufficient', async () => {
    happyPath();
    fake.on('POST', /^\/internal\/reservations$/, () => [409, { error: { code: 'INSUFFICIENT_STOCK', details: { items: [] } } }]);
    const result = await service().create(orderInput, customer);

    expect(result.httpStatus).toBe(409);
    expect(result.error?.code).toBe('INSUFFICIENT_STOCK');
    expect(result.order).toMatchObject({ status: 'FAILED', failureCode: 'INSUFFICIENT_STOCK', inventoryStatus: 'NONE' });
    expect(fake.callsTo('POST', /^\/internal\/payments$/)).toHaveLength(0);
  });

  it('fails with 503 and releases a possible reservation when inventory is unavailable', async () => {
    happyPath();
    fake.on('POST', /^\/internal\/reservations$/, () => [503, {}]);
    const result = await service().create(orderInput, customer);

    expect(result.httpStatus).toBe(503);
    expect(result.order).toMatchObject({ status: 'FAILED', failureCode: 'INVENTORY_UNAVAILABLE', inventoryStatus: 'UNKNOWN' });
    await waitFor(() => fake.callsTo('POST', /\/release$/).length === 1);
  });

  it('marks the order PAYMENT_FAILED (402) and releases stock when the card is declined', async () => {
    happyPath();
    fake.on('POST', /^\/internal\/payments$/, () => [402, { error: { code: 'PAYMENT_DECLINED' } }]);
    const result = await service().create(orderInput, customer);

    expect(result.httpStatus).toBe(402);
    expect(result.order.status).toBe('PAYMENT_FAILED');
    await waitFor(async () => (await orders.findById(result.order.id))!.inventoryStatus === 'RELEASED');
  });

  it('defers the payment (202 PENDING_PAYMENT) when the payment service is unavailable', async () => {
    happyPath();
    fake.on('POST', /^\/internal\/payments$/, () => [503, {}]);
    const result = await service('hybrid').create(orderInput, customer);

    expect(result.httpStatus).toBe(202);
    expect(result.order.status).toBe('PENDING_PAYMENT');
    expect(await outboxFor(result.order.id)).toEqual([
      { kind: 'event', destination: 'order.created', type: 'order.created' },
      { kind: 'queue', destination: 'payment.requests', type: 'payment.requested' },
      { kind: 'event', destination: 'order.payment_pending', type: 'order.payment_pending' },
    ]);
  });

  it('uses cached customer data when the customer service goes down, 503 without cache', async () => {
    happyPath();
    const orderService = service();
    await orderService.create(orderInput, customer); // warms the cache

    fake.on('GET', /^\/internal\/customers\//, () => [503, {}]);
    expect((await orderService.create(orderInput, customer)).httpStatus).toBe(201);
    await expect(service().create(orderInput, customer)).rejects.toMatchObject({ statusCode: 503, code: 'CUSTOMER_SERVICE_UNAVAILABLE' });
  });

  it('enforces who the order is for', async () => {
    happyPath();
    await expect(service().create({ ...orderInput, customerId: crypto.randomUUID() }, customer)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service().create(orderInput, admin)).rejects.toMatchObject({ statusCode: 422, code: 'CUSTOMER_ID_REQUIRED' });
  });
});

describe('deferred payment events', () => {
  async function pendingOrder() {
    happyPath();
    fake.on('POST', /^\/internal\/payments$/, () => [503, {}]);
    const { order } = await service().create(orderInput, customer);
    happyPath();
    return order;
  }

  it('payment.completed moves PENDING_PAYMENT to PAID', async () => {
    const order = await pendingOrder();
    const paymentId = crypto.randomUUID();
    await service().onPaymentCompleted({ orderId: order.id, paymentId });
    expect(await orders.findById(order.id)).toMatchObject({ status: 'PAID', paymentId });
  });

  it('payment.completed for an order cancelled meanwhile triggers a refund', async () => {
    const order = await pendingOrder();
    await service().cancel(order.id, customer, 'changed my mind');
    await service().onPaymentCompleted({ orderId: order.id, paymentId: crypto.randomUUID() });

    expect(fake.callsTo('POST', /\/refund$/)).toHaveLength(1);
    expect(await orders.findById(order.id)).toMatchObject({ status: 'CANCELLED', refundStatus: 'DONE' });
  });

  it('payment.failed fails the order and releases the stock', async () => {
    const order = await pendingOrder();
    await service().onPaymentFailed({ orderId: order.id, reason: 'CARD_DECLINED' });
    expect(await orders.findById(order.id)).toMatchObject({ status: 'PAYMENT_FAILED', inventoryStatus: 'RELEASED' });
  });
});

describe('cancellation', () => {
  it('refunds, releases stock and emits order.cancelled for a PAID order', async () => {
    happyPath();
    const { order } = await service().create(orderInput, customer);
    const cancelled = await service().cancel(order.id, customer, 'changed my mind');

    expect(cancelled).toMatchObject({ status: 'CANCELLED', refundStatus: 'DONE', inventoryStatus: 'RELEASED' });
    expect((await outboxFor(order.id)).map((row) => row.type)).toContain('order.cancelled');
  });

  it('keeps the refund PENDING for the reconciler when payment is down', async () => {
    happyPath();
    const { order } = await service().create(orderInput, customer);
    fake.on('POST', /\/refund$/, () => [503, {}]);
    expect(await service().cancel(order.id, customer, 'x')).toMatchObject({ status: 'CANCELLED', refundStatus: 'PENDING' });

    happyPath();
    await service().reconcile();
    expect(await orders.findById(order.id)).toMatchObject({ refundStatus: 'DONE' });
  });

  it('hides other customers orders (404) and refuses non-cancellable states (409)', async () => {
    happyPath();
    const { order } = await service().create(orderInput, customer);
    const stranger: AuthUser = { ...customer, id: crypto.randomUUID(), customerId: crypto.randomUUID() };
    await expect(service().cancel(order.id, stranger, 'x')).rejects.toMatchObject({ statusCode: 404 });

    await service().onShipmentCreated({ orderId: order.id, shipmentId: crypto.randomUUID(), trackingNumber: 'T1' });
    await expect(service().cancel(order.id, customer, 'x')).rejects.toMatchObject({ statusCode: 409, code: 'ORDER_NOT_CANCELLABLE' });
  });
});

describe('state machine and reconciler', () => {
  it('lets only one of two concurrent transitions win', async () => {
    happyPath();
    fake.on('POST', /^\/internal\/payments$/, () => [503, {}]);
    const { order } = await service().create(orderInput, customer); // PENDING_PAYMENT
    const results = await Promise.all([
      orders.transition(order.id, ['PENDING_PAYMENT'], 'PAID'),
      orders.transition(order.id, ['PENDING_PAYMENT'], 'PAYMENT_FAILED'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await orders.history(order.id)).length).toBe(3); // PENDING, PENDING_PAYMENT, one winner
  });

  it('re-requests the shipment of a PAID order left without shipment, at most once per delay', async () => {
    happyPath();
    const { order } = await service('hybrid').create(orderInput, customer); // PAID, waits for the shipment event
    // the fire-and-forget stock commit also touches updated_at: let it finish before ageing the order
    await waitFor(async () => (await orders.findById(order.id))!.inventoryStatus === 'COMMITTED');
    const shipmentRequests = async () =>
      (await outboxFor(order.id)).filter((row) => row.destination === 'shipping.requests').length;

    await service().reconcile();
    expect(await shipmentRequests()).toBe(0); // recently paid: the event-driven path still has time

    await db.query('test.age', `UPDATE orders SET updated_at = now() - interval '10 minutes' WHERE id = $1`, [order.id]);
    await Promise.all([service().reconcile(), service().reconcile()]); // two replicas at once
    expect(await shipmentRequests()).toBe(1);

    await service().reconcile(); // throttled: requested less than 5 minutes ago
    expect(await shipmentRequests()).toBe(1);

    await db.query('test.age', `UPDATE orders SET shipment_requested_at = now() - interval '10 minutes' WHERE id = $1`, [order.id]);
    await service().reconcile(); // still not shipped after the delay: ask again
    expect(await shipmentRequests()).toBe(2);

    await service().onShipmentCreated({ orderId: order.id, shipmentId: crypto.randomUUID(), trackingNumber: 'T1' });
    await db.query('test.age', `UPDATE orders SET updated_at = now() - interval '1 hour', shipment_requested_at = NULL WHERE id = $1`, [order.id]);
    await service().reconcile(); // SHIPPED: nothing to recover
    expect(await shipmentRequests()).toBe(2);
  });

  it('never re-requests shipments for cancelled orders', async () => {
    happyPath();
    const { order } = await service().create(orderInput, customer);
    await waitFor(async () => (await orders.findById(order.id))!.inventoryStatus === 'COMMITTED');
    await service().cancel(order.id, customer, 'x');
    await db.query('test.age', `UPDATE orders SET updated_at = now() - interval '1 hour' WHERE id = $1`, [order.id]);
    await service().reconcile();
    expect((await outboxFor(order.id)).map((row) => row.destination)).not.toContain('shipping.requests');
  });

  it('recovers an order stuck in PENDING with reserved stock by deferring its payment', async () => {
    happyPath();
    const order = await orders.insert({
      id: crypto.randomUUID(), customerId: CUSTOMER_ID, shippingAddress: address,
      paymentMethod: { type: 'card', token: 'tok_visa' }, currency: 'USD', createdBy: customer.id,
      items: [{ productId: PRODUCT_A, quantity: 1 }],
    });
    await orders.applyPricing(order.id, [{ productId: PRODUCT_A, name: 'Mouse', sku: 'MOUSE', unitPrice: 29.99 }], 29.99);
    await db.query('test.age', `UPDATE orders SET updated_at = now() - interval '10 minutes' WHERE id = $1`, [order.id]);

    await service().reconcile();
    expect((await orders.findById(order.id))!.status).toBe('PENDING_PAYMENT');
    expect((await outboxFor(order.id)).map((row) => row.destination)).toContain('payment.requests');
  });
});
