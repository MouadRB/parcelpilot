import { Database, createApp, env, envInt, finalizeApp, logger, startServer } from '@ecom/common';
import { CustomerRepository, SCHEMA } from './repository';
import { internalRouter, publicRouter } from './routes';

async function main(): Promise<void> {
  const db = new Database(env('DATABASE_URL'));
  await db.waitUntilReady();
  await db.migrate(SCHEMA);
  const customers = new CustomerRepository(db);

  const app = createApp({ healthChecks: [{ name: 'database', critical: true, check: () => db.healthCheck() }] });
  app.use('/customers', publicRouter(customers));
  app.use('/internal', internalRouter(customers));
  finalizeApp(app);

  startServer(app, envInt('PORT', 3001), () => db.close());
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Customer service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
