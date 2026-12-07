import {
  AppError,
  Database,
  MessageBroker,
  NonRetryableError,
  Outbox,
  createApp,
  env,
  envInt,
  finalizeApp,
  logger,
  startServer,
} from '@ecom/common';
import { ZodError } from 'zod';
import { ChaosController } from './gateway';
import { PaymentService } from './payments';
import { PaymentRepository, SCHEMA } from './repository';
import { internalRouter, paymentRequestSchema, publicRouter } from './routes';

/** Queue fed by the Order Service fallback when the payment service was unavailable. */
export const PAYMENT_REQUESTS_QUEUE = 'payment.requests';

async function main(): Promise<void> {
  const db = new Database(env('DATABASE_URL'));
  await db.waitUntilReady();
  await db.migrate(SCHEMA);

  const broker = new MessageBroker(env('RABBITMQ_URL'));
  const outbox = new Outbox(db, broker);
  const payments = new PaymentRepository(db);
  const chaos = new ChaosController();
  const service = new PaymentService(db, payments, outbox, chaos);

  // Deferred payments (Phase 5 fallback "queue payment for later processing")
  await broker.consume({
    queue: PAYMENT_REQUESTS_QUEUE,
    maxRetries: envInt('PAYMENT_QUEUE_MAX_RETRIES', 30),
    retryDelayMs: envInt('PAYMENT_QUEUE_RETRY_DELAY_MS', 10_000),
    handler: async (message) => {
      let request;
      try {
        request = paymentRequestSchema.parse(message.data);
      } catch (error) {
        if (error instanceof ZodError) throw new NonRetryableError(`Invalid payment request: ${error.message}`);
        throw error;
      }
      try {
        await service.process(request, 'queue');
      } catch (error) {
        // 4xx are definitive business answers, everything else is retried later
        if (error instanceof AppError && error.statusCode < 500) throw new NonRetryableError(error.message);
        throw error;
      }
    },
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
  app.use('/payments', publicRouter(payments, chaos));
  finalizeApp(app);

  startServer(app, envInt('PORT', 3004), async () => {
    outbox.stop();
    await broker.close();
    await db.close();
  });
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Payment service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
