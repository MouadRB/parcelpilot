import {
  Database,
  MessageBroker,
  Outbox,
  ServiceClient,
  communicationMode,
  createApp,
  env,
  envInt,
  finalizeApp,
  logger,
  startServer,
} from '@ecom/common';
import { SCHEMA, ShipmentRepository } from './repository';
import { internalRouter, publicRouter } from './routes';
import { ShippingService } from './shipping';

async function main(): Promise<void> {
  const mode = communicationMode();
  const db = new Database(env('DATABASE_URL'));
  await db.waitUntilReady();
  await db.migrate(SCHEMA);

  const broker = new MessageBroker(env('RABBITMQ_URL'));
  const outbox = new Outbox(db, broker);
  const shipments = new ShipmentRepository(db);
  const orders = new ServiceClient({
    service: 'order-service',
    baseURL: env('ORDER_SERVICE_URL', 'http://order-service:3003'),
    timeoutMs: 3000,
  });
  const service = new ShippingService(db, shipments, outbox, orders);

  // Hybrid mode: "Shipping Service listens for PaymentCompleted to start delivery".
  // Sync mode: the Order Service calls us over REST, so the binding is removed.
  await broker.consume<{ orderId: string }>({
    queue: 'shipping-service.payment-events',
    bindings: mode === 'hybrid' ? ['payment.completed'] : [],
    unbind: mode === 'hybrid' ? [] : ['payment.completed'],
    handler: (message) => service.createForOrder(message.data.orderId, 'event'),
  });
  // Compensation when an order is cancelled (both modes)
  await broker.consume<{ orderId: string }>({
    queue: 'shipping-service.order-events',
    bindings: ['order.cancelled'],
    handler: (message) => service.cancelForOrder(message.data.orderId),
  });
  // Deferred shipment requests (fallback when this service was down during a sync call)
  await broker.consume<{ orderId: string }>({
    queue: 'shipping.requests',
    handler: (message) => service.createForOrder(message.data.orderId, 'queue'),
  });
  broker.start();
  outbox.start();

  const app = createApp({
    healthChecks: [
      { name: 'database', critical: true, check: () => db.healthCheck() },
      { name: 'rabbitmq', critical: false, check: () => broker.connected },
    ],
  });
  app.use('/internal', internalRouter(service));
  app.use('/shipments', publicRouter(service, shipments));
  finalizeApp(app);

  logger.info('shipping.mode', `Communication mode: ${mode}`, { communicationMode: mode });
  startServer(app, envInt('PORT', 3005), async () => {
    outbox.stop();
    await broker.close();
    await db.close();
  });
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Shipping service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
