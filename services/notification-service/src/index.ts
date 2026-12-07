import {
  AppError,
  Database,
  MessageBroker,
  MessageEnvelope,
  NonRetryableError,
  ServiceClient,
  communicationMode,
  createApp,
  env,
  envInt,
  finalizeApp,
  logger,
  startServer,
} from '@ecom/common';
import { ZodError } from 'zod';
import { NotificationRequest, NotificationType, Notifier } from './notifier';
import { NotificationRepository, SCHEMA } from './repository';
import { internalRouter, notificationRequestSchema, publicRouter } from './routes';

/** Domain event -> customer notification. */
const EVENT_NOTIFICATIONS: Record<string, NotificationType> = {
  'order.created': 'ORDER_PLACED',
  'order.payment_pending': 'PAYMENT_PENDING',
  'order.failed': 'ORDER_FAILED',
  'payment.completed': 'PAYMENT_COMPLETED',
  'payment.failed': 'PAYMENT_FAILED',
  'shipment.created': 'ORDER_SHIPPED',
  'shipment.delivered': 'ORDER_DELIVERED',
  'order.cancelled': 'ORDER_CANCELLED',
  'payment.refunded': 'PAYMENT_REFUNDED',
};

/**
 * In sync mode the Order Service notifies the order-creation steps over REST,
 * so only events happening outside that flow are consumed.
 */
const ALWAYS_CONSUMED = ['shipment.delivered', 'order.cancelled', 'payment.refunded'];

/** 4xx business errors cannot succeed on retry: dead-letter them. */
async function asConsumer(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ZodError) throw new NonRetryableError(`Invalid notification request: ${error.message}`);
    if (error instanceof AppError && error.statusCode < 500) throw new NonRetryableError(error.message);
    throw error;
  }
}

async function main(): Promise<void> {
  const mode = communicationMode();
  const db = new Database(env('DATABASE_URL'));
  await db.waitUntilReady();
  await db.migrate(SCHEMA);

  const broker = new MessageBroker(env('RABBITMQ_URL'));
  const notifications = new NotificationRepository(db);
  const customers = new ServiceClient({
    service: 'customer-service',
    baseURL: env('CUSTOMER_SERVICE_URL', 'http://customer-service:3001'),
    timeoutMs: 3000,
  });
  const notifier = new Notifier(notifications, customers);

  const allEvents = Object.keys(EVENT_NOTIFICATIONS);
  const bindings = mode === 'hybrid' ? allEvents : ALWAYS_CONSUMED;
  await broker.consume<Record<string, unknown>>({
    queue: 'notification-service.events',
    bindings,
    unbind: allEvents.filter((event) => !bindings.includes(event)),
    handler: (message: MessageEnvelope<Record<string, unknown>>) =>
      asConsumer(async () => {
        const type = EVENT_NOTIFICATIONS[message.type];
        const customerId = message.data.customerId;
        if (!type || typeof customerId !== 'string') throw new NonRetryableError(`Cannot notify for ${message.type}`);
        const request: NotificationRequest = {
          type,
          customerId,
          orderId: typeof message.data.orderId === 'string' ? message.data.orderId : null,
          data: message.data,
        };
        await notifier.send(request);
      }),
  });
  // Notifications queued by the Order Service fallback when this service was down
  await broker.consume<unknown>({
    queue: 'notification.requests',
    handler: (message) => asConsumer(() => notifier.send(notificationRequestSchema.parse(message.data))),
  });
  broker.start();

  const app = createApp({
    healthChecks: [
      { name: 'database', critical: true, check: () => db.healthCheck() },
      { name: 'rabbitmq', critical: false, check: () => broker.connected },
    ],
  });
  app.use('/internal', internalRouter(notifier, notifications, env('ONCALL_EMAIL', 'oncall@ecommerce.local')));
  app.use('/notifications', publicRouter(notifications));
  finalizeApp(app);

  logger.info('notification.mode', `Communication mode: ${mode}`, { communicationMode: mode, bindings });
  startServer(app, envInt('PORT', 3006), async () => {
    await broker.close();
    await db.close();
  });
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Notification service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
