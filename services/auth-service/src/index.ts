import { Database, ServiceClient, createApp, env, envInt, finalizeApp, logger, startServer } from '@ecom/common';
import { authRouter, usersRouter } from './routes';
import { SCHEMA } from './schema';
import { TokenService } from './tokens';
import { UserRepository } from './users';

async function main(): Promise<void> {
  const db = new Database(env('DATABASE_URL'));
  await db.waitUntilReady();
  await db.migrate(SCHEMA);

  const users = new UserRepository(db);
  await users.seed([
    { email: env('ADMIN_EMAIL', 'admin@ecommerce.local'), password: env('ADMIN_PASSWORD', 'Admin@12345'), role: 'admin' },
    { email: env('STAFF_EMAIL', 'staff@ecommerce.local'), password: env('STAFF_PASSWORD', 'Staff@12345'), role: 'staff' },
  ]);

  const tokens = new TokenService(
    db,
    envInt('ACCESS_TOKEN_TTL_SECONDS', 900),
    envInt('REFRESH_TOKEN_TTL_SECONDS', 7 * 24 * 3600),
  );
  const customers = new ServiceClient({
    service: 'customer-service',
    baseURL: env('CUSTOMER_SERVICE_URL', 'http://customer-service:3001'),
    timeoutMs: 3000,
  });

  const app = createApp({
    healthChecks: [{ name: 'database', critical: true, check: () => db.healthCheck() }],
    // called by the gateway for every API request: must never be throttled per IP
    rateLimitExemptPaths: ['/auth/verify'],
  });
  app.use('/auth', authRouter(users, tokens, customers));
  app.use('/users', usersRouter(users));
  finalizeApp(app);

  startServer(app, envInt('PORT', 3007), () => db.close());
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Auth service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
