import {
  Database,
  MessageBroker,
  Outbox,
  SERVICE_NAME,
  communicationMode,
  createApp,
  env,
  envInt,
  finalizeApp,
  logger,
  runWithContext,
  startServer,
} from '@ecom/common';
import crypto from 'node:crypto';
import { createClients } from './clients';
import { ordersByStatus } from './metrics';
import { OrderService } from './order-service';
import { OrderRepository, SCHEMA } from './repository';
import { internalRouter, publicRouter, resilienceRouter } from './routes';

async function main(): Promise<void> {
  const mode = communicationMode();
  const db = new Database(env('DATABASE_URL'));
  await db.waitUntilReady();
  await db.migrate(SCHEMA);

  const broker = new MessageBroker(env('RABBITMQ_URL'));
  const outbox = new Outbox(db, broker);
  const orders = new OrderRepository(db);
  const clients = createClients();
  const service = new OrderService(
    db,
    orders,
    outbox,
    clients,
    mode,
    envInt('CUSTOMER_CACHE_TTL_SECONDS', 3600),
    envInt('SHIPMENT_RECOVERY_AFTER_SECONDS', 300),
  );

  // Events consumed in both modes: deferred payment results and shipment progress
  await broker.consume<{ orderId: string; paymentId: string; reason?: string | null }>({
    queue: 'order-service.payment-events',
    bindings: ['payment.completed', 'payment.failed'],
    handler: async (message) => {
      if (message.type === 'payment.completed') await service.onPaymentCompleted(message.data);
      else if (message.type === 'payment.failed') await service.onPaymentFailed(message.data);
    },
  });
  await broker.consume<{ orderId: string; shipmentId: string; trackingNumber: string; carrier?: string }>({
    queue: 'order-service.shipment-events',
    bindings: ['shipment.created', 'shipment.delivered'],
    handler: async (message) => {
      if (message.type === 'shipment.created') await service.onShipmentCreated(message.data);
      else if (message.type === 'shipment.delivered') await service.onShipmentDelivered(message.data);
    },
  });
  broker.start();
  outbox.start();

  // Reconciler: retries compensations (stock release) and recovers interrupted orders
  const reconciler = setInterval(() => {
    void runWithContext({ correlationId: `reconciler-${crypto.randomUUID()}` }, () =>
      service.reconcile().catch((error) => logger.error('order.reconcile.failed', 'Reconciliation failed', { error })),
    );
  }, envInt('RECONCILE_INTERVAL_MS', 30_000));
  reconciler.unref();

  // orders_by_status gauge refreshed from the database
  const statusTimer = setInterval(async () => {
    try {
      const counts = await orders.countByStatus();
      ordersByStatus.reset();
      for (const { status, count } of counts) ordersByStatus.set({ service: SERVICE_NAME, status }, count);
    } catch {
      // database temporarily unavailable
    }
  }, 15_000);
  statusTimer.unref();

  const app = createApp({
    healthChecks: [
      { name: 'database', critical: true, check: () => db.healthCheck() },
      { name: 'rabbitmq', critical: false, check: () => broker.connected },
    ],
  });
  app.use('/orders', publicRouter(service, orders));
  app.use('/resilience', resilienceRouter(service, clients));
  app.use('/internal', internalRouter(orders));
  finalizeApp(app);

  logger.info('order.mode', `Communication mode: ${mode}`, { communicationMode: mode });
  startServer(app, envInt('PORT', 3003), async () => {
    clearInterval(reconciler);
    clearInterval(statusTimer);
    outbox.stop();
    await broker.close();
    await db.close();
  });
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Order service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
